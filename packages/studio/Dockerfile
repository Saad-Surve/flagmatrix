FROM node:22-alpine
WORKDIR /app
COPY packages/studio/package.json ./package.json
COPY packages/studio/src ./src
COPY packages/contracts/examples/crave.matrix.json ./matrix.json
ENV MATRIX_PATH=/app/matrix.json
EXPOSE 4000
CMD ["npm", "start"]
