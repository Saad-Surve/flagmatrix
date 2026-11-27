# Multi-stage build: Maven (wrapper) -> shaded jar -> small JRE image.
# Optional, behind a TLS-intercepting proxy: --build-context ca=<dir> --build-arg MAVEN_OPTS=-Djavax.net.ssl.trustStore=/ca/<file>
FROM scratch AS ca
FROM maven:3.9-eclipse-temurin-21 AS build
ARG MAVEN_OPTS=""
ENV MAVEN_OPTS=${MAVEN_OPTS}
WORKDIR /build
COPY pom.xml ./
RUN --mount=type=bind,from=ca,target=/ca mvn -B -q dependency:go-offline
COPY src src
RUN --mount=type=bind,from=ca,target=/ca mvn -B -q -DskipTests package

FROM eclipse-temurin:21-jre-alpine
RUN addgroup -S crave && adduser -S crave -G crave
WORKDIR /app
COPY --from=build /build/target/crave-pricing.jar app.jar
USER crave
ENV PORT=8080 JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=60 -Dfile.encoding=UTF-8 -Dstdout.encoding=UTF-8"
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["java", "-jar", "app.jar"]
