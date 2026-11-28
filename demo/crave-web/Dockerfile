# Optional, behind a TLS-intercepting proxy: --build-context ca=<dir> --build-arg NODE_EXTRA_CA_CERTS=/ca/<file>
FROM scratch AS ca
FROM node:22-alpine
ARG NODE_EXTRA_CA_CERTS=""
WORKDIR /app
COPY package.json ./
RUN --mount=type=bind,from=ca,target=/ca NODE_EXTRA_CA_CERTS=${NODE_EXTRA_CA_CERTS} npm install --omit=dev --no-audit --no-fund
COPY src ./src
COPY public ./public
ENV NODE_ENV=production
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "src/server.js"]
