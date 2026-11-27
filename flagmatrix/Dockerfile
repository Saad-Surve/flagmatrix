# FlagMatrix all-in-one image: Safe Shim (Java, :4001) + FlagMatrix server (Studio + runner, :4000) + CLI.
#
#   docker build -t flagmatrix/flagmatrix flagmatrix/
#   docker run -p 4000:4000 -p 4001:4001 -e FLAGSMITH_API_URL=http://flagsmith:8000/api/v1 \
#     -e FLAGSMITH_ADMIN_TOKEN=... -v flagmatrix-data:/data flagmatrix/flagmatrix
#
# Chromium comes from the official Playwright image (same version as the npm `playwright`
# dependency), copied into a slim Node base so the image doesn't carry Firefox and WebKit.
ARG PLAYWRIGHT_VERSION=1.65.1

# ---- Safe Shim (Java 21): jar + jlink-trimmed JRE + CDS archive. Mirrors shim/Dockerfile. ----
FROM scratch AS ca
FROM maven:3.9-eclipse-temurin-21 AS shim-build
ARG MAVEN_OPTS=""
ENV MAVEN_OPTS=${MAVEN_OPTS}
WORKDIR /build
COPY shim/pom.xml shim/pom.xml
COPY packages/contracts/schema packages/contracts/schema
RUN --mount=type=bind,from=ca,target=/ca cd shim && mvn -B -q dependency:go-offline
COPY shim/src shim/src
RUN --mount=type=bind,from=ca,target=/ca cd shim && mvn -B -q -o -DskipTests package
RUN jlink --add-modules java.base,java.net.http,jdk.httpserver,java.logging,java.naming,jdk.crypto.ec,jdk.unsupported \
      --strip-debug --no-man-pages --no-header-files --compress=zip-9 --generate-cds-archive \
      --output /opt/flagmatrix-shim/jre \
 && cp shim/target/flagmatrix-shim.jar /opt/flagmatrix-shim/flagmatrix-shim.jar

# ---- Node packages (contracts, runner, studio, CLI) -----------------------------------------
FROM node:22-bookworm-slim AS node-build
WORKDIR /opt/flagmatrix
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/runner/package.json packages/runner/
COPY packages/studio/package.json packages/studio/
COPY packages/cli/package.json packages/cli/
RUN npm ci --ignore-scripts --no-audit --no-fund --workspace @flagmatrix/contracts --workspace @flagmatrix/runner --workspace @flagmatrix/studio --workspace flagmatrix --include-workspace-root
COPY packages/contracts packages/contracts
COPY packages/runner packages/runner
COPY packages/studio packages/studio
COPY packages/cli packages/cli
COPY examples examples
RUN npm run build --workspace @flagmatrix/contracts --workspace @flagmatrix/runner --workspace flagmatrix \
 && npm prune --omit=dev --ignore-scripts \
 && rm -rf packages/*/src/**/*.test.* packages/studio/screenshots

# ---- Browsers ------------------------------------------------------------------------------
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble AS browsers
RUN mkdir /out && cp -r /ms-playwright/chromium_headless_shell-* /out/

# ---- Runtime -------------------------------------------------------------------------------
FROM node:22-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_ENV=production \
    FLAGMATRIX_DATA_DIR=/data \
    FLAGMATRIX_SHIM_URL=http://127.0.0.1:4001 \
    FLAGMATRIX_PORT=4000 \
    FLAGMATRIX_SHIM_PORT=4001
COPY --from=shim-build /opt/flagmatrix-shim /opt/flagmatrix-shim
COPY --from=node-build /opt/flagmatrix /opt/flagmatrix
COPY --from=browsers /out /ms-playwright
RUN cd /opt/flagmatrix && npx --no-install playwright install-deps chromium-headless-shell \
 && rm -rf /var/lib/apt/lists/* \
 && ln -s /opt/flagmatrix/packages/cli/dist/flagmatrix.js /usr/local/bin/flagmatrix \
 && useradd --create-home --uid 1001 flagmatrix \
 && mkdir -p /data /config && chown flagmatrix:flagmatrix /data
COPY docker/entrypoint.sh /usr/local/bin/flagmatrix-entrypoint
USER flagmatrix
WORKDIR /data
VOLUME /data
EXPOSE 4000 4001
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "Promise.all([fetch('http://127.0.0.1:4000/health'),fetch('http://127.0.0.1:4001/__flagmatrix/health')]).then(r=>process.exit(r.every(x=>x.ok)?0:1),()=>process.exit(1))"
ENTRYPOINT ["flagmatrix-entrypoint"]
CMD ["server"]
