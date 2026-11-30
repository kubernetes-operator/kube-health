# health-api + UI. Build context: app/   →  docker build -f deploy/Dockerfile -t <image> .
# No npm dependencies: Node.js built-ins only. Base image already present locally (offline build).
FROM node:22-alpine
WORKDIR /app
COPY server ./server
COPY index.html ./index.html
COPY src ./src
COPY package.json ./package.json
ENV NODE_ENV=production PORT=8080
USER 1000
EXPOSE 8080
CMD ["node", "server/server.mjs"]
