FROM node:22-alpine
WORKDIR /app
COPY apps/crave/package.json ./package.json
COPY apps/crave/src ./src
EXPOSE 3000
CMD ["npm", "start"]
