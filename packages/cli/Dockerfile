FROM mcr.microsoft.com/playwright:v1.56.0-noble
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY packages/contracts/src ./packages/contracts/src
COPY packages/contracts/examples ./packages/contracts/examples
COPY packages/runner/package.json packages/runner/tsconfig.json ./packages/runner/
COPY packages/runner/src ./packages/runner/src
COPY packages/cli/package.json packages/cli/tsconfig.json ./packages/cli/
COPY packages/cli/src ./packages/cli/src
RUN npm install --no-package-lock --ignore-scripts \
    && npm run build --workspace @flagmatrix/cli \
    && npx playwright install chromium
ENV NODE_ENV=production
CMD ["npm", "exec", "--workspace", "@flagmatrix/cli", "flagmatrix"]
