FROM mcr.microsoft.com/playwright:v1.56.0-noble

WORKDIR /app

# Build from the repository root so npm resolves the shared contracts workspace.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY packages/contracts/src ./packages/contracts/src
COPY packages/runner/package.json packages/runner/tsconfig.json ./packages/runner/
COPY packages/runner/src ./packages/runner/src

RUN npm install --no-package-lock --ignore-scripts \
    && npm run build --workspace @flagmatrix/runner \
    && npx playwright install chromium

ENV NODE_ENV=production
ENV PORT=4002
ENV ARTIFACTS_DIR=/app/artifacts
EXPOSE 4002

CMD ["npm", "run", "start", "--workspace", "@flagmatrix/runner"]
