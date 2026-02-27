FROM node:20-alpine
WORKDIR /app
COPY session-manager/package.json ./
RUN npm install --production
COPY session-manager/server.js session-manager/redis.js ./
COPY frontend ./frontend
EXPOSE 3000
CMD ["node", "server.js"]
