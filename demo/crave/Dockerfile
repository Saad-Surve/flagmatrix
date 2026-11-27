FROM node:22-alpine
WORKDIR /app
COPY apps/crave/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY apps/crave/src ./src
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "src/server.js"]
