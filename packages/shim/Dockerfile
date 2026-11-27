FROM node:22-bookworm-slim

WORKDIR /app

# Build from the repository root so npm resolves the shared contracts workspace.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY packages/contracts/src ./packages/contracts/src
COPY packages/shim/package.json packages/shim/tsconfig.json ./packages/shim/
COPY packages/shim/src ./packages/shim/src

RUN npm install --no-package-lock --ignore-scripts \
    && npm run build --workspace @flagmatrix/shim

ENV NODE_ENV=production
ENV PORT=4001
EXPOSE 4001

CMD ["npm", "run", "start", "--workspace", "@flagmatrix/shim"]
