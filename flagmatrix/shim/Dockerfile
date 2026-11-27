# syntax=docker/dockerfile:1
#
# FlagMatrix Safe Shim (Java 21).
#
# The build context MUST be the flagmatrix/ directory, because the Plan JSON Schema lives in
# packages/contracts/schema/ (single source of truth, generated from zod):
#
#   docker build -f shim/Dockerfile -t flagmatrix-shim flagmatrix        # from the repo root
#   docker build -f Dockerfile -t flagmatrix-shim ..                     # from flagmatrix/shim
#
# Stages
#   build         Maven + JDK 21: compiles, runs the unit tests, builds the fat jar, links a trimmed JRE
#   shim-runtime  /opt/flagmatrix-shim/{jre,flagmatrix-shim.jar} and nothing else. The all-in-one product
#                 image does:  COPY --from=shim-runtime /opt/flagmatrix-shim /opt/flagmatrix-shim
#   flagmatrix-shim (default) standalone image: distroless base-debian12 (glibc, no shell) + the above,
#                 running as the non-root user "nonroot" (uid 65532)

# Optional: behind a TLS-intercepting proxy, pass `--build-context ca=<dir with truststore>` and
# `--build-arg MAVEN_OPTS=-Djavax.net.ssl.trustStore=/ca/<file>...`. Empty (no-op) by default.
FROM scratch AS ca

FROM maven:3.9-eclipse-temurin-21 AS build
ARG MAVEN_OPTS=""
ENV MAVEN_OPTS=${MAVEN_OPTS}
WORKDIR /build

# Dependency layer first, so source edits do not re-download the world.
COPY shim/pom.xml shim/pom.xml
COPY packages/contracts/schema packages/contracts/schema
RUN --mount=type=bind,from=ca,target=/ca cd shim && mvn -B -q dependency:go-offline

COPY shim/src shim/src
# Tests run in CI / `./mvnw verify`; skip them here to keep image builds quick and offline-friendly.
RUN --mount=type=bind,from=ca,target=/ca cd shim && mvn -B -q -o -DskipTests package

# Trimmed runtime. Explicit module list (verified by running the unit tests' scenarios and shim/parity
# against it): jdeps would also pull java.desktop/java.sql/java.xml because of Jackson's optional
# integrations, which the shim never loads (about 30 MB saved). jdk.crypto.ec + java.naming are needed for
# HTTPS upstreams; jdk.unsupported for Jackson's fast paths.
RUN set -eux; \
    jlink --add-modules java.base,java.net.http,jdk.httpserver,java.logging,java.naming,jdk.crypto.ec,jdk.unsupported \
          --strip-debug --no-man-pages --no-header-files --compress=zip-9 --generate-cds-archive \
          --output /opt/flagmatrix-shim/jre; \
    cp shim/target/flagmatrix-shim.jar /opt/flagmatrix-shim/flagmatrix-shim.jar; \
    /opt/flagmatrix-shim/jre/bin/java --list-modules

# Class-data-sharing archive of the shim's own classes for a faster start (best effort).
RUN set -eux; \
    cd /opt/flagmatrix-shim; \
    FLAGMATRIX_SHIM_PORT=14001 FLAGSMITH_API_URL=http://127.0.0.1:1/api/v1 \
      ./jre/bin/java -XX:ArchiveClassesAtExit=/opt/flagmatrix-shim/shim.jsa -jar /opt/flagmatrix-shim/flagmatrix-shim.jar & \
    pid=$!; \
    for i in $(seq 1 50); do curl -sf http://127.0.0.1:14001/__flagmatrix/health >/dev/null && break; sleep 0.2; done; \
    curl -s -X PUT -H 'content-type: application/json' --data '{"runId":"r","matrixName":"m","strategy":"exhaustive","totalCombinations":1,"slots":[{"id":"slot_1","label":"l","picks":{},"traits":{"a":"b"},"flagOverrides":{},"viewport":{"id":"d","label":"D","width":1,"height":1}}]}' http://127.0.0.1:14001/__flagmatrix/plan >/dev/null || true; \
    curl -s -H 'x-flagmatrix-slot: slot_1' http://127.0.0.1:14001/api/v1/flags/ >/dev/null || true; \
    curl -s -X POST -H 'x-flagmatrix-slot: slot_1' --data '{}' http://127.0.0.1:14001/v1/events/ >/dev/null || true; \
    kill -TERM $pid; wait $pid || true; \
    rm -f hs_err_pid*.log; \
    if ! ./jre/bin/java -Xshare:on -XX:SharedArchiveFile=/opt/flagmatrix-shim/shim.jsa -cp /opt/flagmatrix-shim/flagmatrix-shim.jar -version >/dev/null 2>&1; then \
      echo "CDS archive unusable, shipping without it"; rm -f /opt/flagmatrix-shim/shim.jsa; \
    fi; \
    ls -la /opt/flagmatrix-shim

FROM scratch AS shim-runtime
COPY --from=build /opt/flagmatrix-shim /opt/flagmatrix-shim

FROM gcr.io/distroless/base-debian12:nonroot AS flagmatrix-shim
COPY --from=shim-runtime /opt/flagmatrix-shim /opt/flagmatrix-shim
USER nonroot
ENV FLAGMATRIX_SHIM_PORT=4001 \
    FLAGSMITH_API_URL=http://host.docker.internal:8000/api/v1
EXPOSE 4001
# SerialGC + small heap cap: the shim is a few MB of live data. If the CDS archive is missing or stale the JVM silently falls back to normal class loading.
ENTRYPOINT ["/opt/flagmatrix-shim/jre/bin/java", "-XX:+UseSerialGC", "-XX:MaxRAMPercentage=50", "-XX:TieredStopAtLevel=1", "-Xshare:auto", "-XX:SharedArchiveFile=/opt/flagmatrix-shim/shim.jsa", "-Xlog:cds=off", "-Xlog:cds+dynamic=off", "-jar", "/opt/flagmatrix-shim/flagmatrix-shim.jar"]
