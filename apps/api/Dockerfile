# Development/demo image for the clinic API. Dependencies are installed from the workspace lockfile.
FROM node:22-alpine
WORKDIR /app
RUN npm install -g pnpm@12.18.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/frontend/package.json ./apps/frontend/
RUN pnpm install --frozen-lockfile --filter @clinic/api...
COPY apps/api/server.mjs ./apps/api/
COPY apps/api/lib ./apps/api/lib
WORKDIR /app/apps/api
USER node
CMD ["node", "server.mjs"]
