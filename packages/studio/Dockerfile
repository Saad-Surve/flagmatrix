FROM node:22-bookworm-slim
WORKDIR /app
# The Studio imports the runner's planner, so build from the repository root.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY packages/contracts/src ./packages/contracts/src
COPY packages/contracts/examples ./packages/contracts/examples
COPY packages/runner/package.json packages/runner/tsconfig.json ./packages/runner/
COPY packages/runner/src ./packages/runner/src
COPY packages/studio/package.json ./packages/studio/
COPY packages/studio/src ./packages/studio/src
RUN npm install --no-package-lock --ignore-scripts --no-audit --no-fund \
    && npm run build --workspace @flagmatrix/contracts \
    && npm run build --workspace @flagmatrix/runner
ENV NODE_ENV=production
ENV PORT=4000
ENV MATRIX_PATH=/app/packages/contracts/examples/crave.matrix.json
EXPOSE 4000
CMD ["node", "packages/studio/src/server.js"]
