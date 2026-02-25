# NanoClaw Orchestrator Container
# Runs the orchestrator process that manages agent Jobs via k8s API

FROM node:22-slim

RUN apt-get update && apt-get install -y git sqlite3 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/
RUN npx tsc
RUN npm prune --production

COPY container/skills/ ./container/skills/
COPY container/agent-runner/src/ ./container/agent-runner/src/

RUN mkdir -p /app/data /app/store /app/groups \
    && chown -R node:node /app/data /app/store /app/groups

USER node

ENTRYPOINT ["node", "dist/index.js"]
