# Multi-stage build: Maven (wrapper) -> shaded jar -> small JRE image.
FROM eclipse-temurin:21-jdk AS build
WORKDIR /build
COPY .mvn .mvn
COPY mvnw pom.xml ./
RUN chmod +x mvnw && ./mvnw -B -q dependency:go-offline
COPY src src
RUN ./mvnw -B -q package

FROM eclipse-temurin:21-jre-alpine
RUN addgroup -S crave && adduser -S crave -G crave
WORKDIR /app
COPY --from=build /build/target/crave-pricing.jar app.jar
USER crave
ENV PORT=8080 JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=60 -Dfile.encoding=UTF-8 -Dstdout.encoding=UTF-8"
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["java", "-jar", "app.jar"]
