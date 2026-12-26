FROM node:20-alpine

WORKDIR /app
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev
COPY server/server.js ./server/server.js
COPY server/src ./server/src
COPY client/package.json client/package-lock.json ./client/
RUN cd client && npm ci
COPY client ./client
RUN npm --prefix client run build

ENV NODE_ENV=production
ENV PORT=10000
EXPOSE 10000
CMD ["node", "server/server.js"]
