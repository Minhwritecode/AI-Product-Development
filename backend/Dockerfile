FROM node:22-alpine AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json

FROM workspace AS build
RUN npm ci --workspace backend --include=dev
COPY backend/tsconfig.json backend/
COPY backend/src backend/src
RUN npm run build --workspace backend

FROM workspace AS dependencies
RUN npm ci --workspace backend --omit=dev

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app/backend
COPY --from=dependencies /app/node_modules /app/node_modules
COPY --from=dependencies /app/backend/package.json ./
COPY --from=build /app/backend/dist ./dist
COPY backend/src/db/migrations ./dist/db/migrations
COPY backend/docker-entrypoint.sh ./
USER node
EXPOSE 5000
CMD ["sh", "docker-entrypoint.sh"]
