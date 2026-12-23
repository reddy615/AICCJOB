FROM node:20-alpine

WORKDIR /app
RUN npm install -g concurrently

COPY package.json package-lock.json ./
COPY server/package.json server/package-lock.json ./server/
COPY client/package.json client/package-lock.json ./client/
RUN npm install --omit=dev && npm --prefix server install --omit=dev && npm --prefix client install --omit=dev

COPY server ./server
COPY client ./client

ENV NODE_ENV=production
ENV PORT=10000
EXPOSE 10000
CMD ["node", "server/server.js"]
