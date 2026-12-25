FROM node:22-alpine

WORKDIR /app

# Install dependencies cleanly using Docker layer cache
COPY package*.json ./
RUN npm install

# Build production bundle and keep only runtime dependencies (including tsx)
COPY . .
RUN npm run build && npm prune --omit=dev && npm cache clean --force

ENV NODE_ENV=production
ENV PORT=3000
ENV ALLOW_LAN_DRIVES=true
ENV PERSIST_DRIVES=true
ENV DATA_DIR=/app/data

RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 3000

CMD ["npm", "run", "start"]
