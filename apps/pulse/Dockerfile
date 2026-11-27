FROM node:22-alpine
WORKDIR /app
COPY apps/pulse/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY apps/pulse/src ./src
ENV NODE_ENV=production
EXPOSE 3001
CMD ["node", "src/server.js"]
