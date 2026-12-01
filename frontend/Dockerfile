FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci --workspace frontend --include=dev
COPY frontend/tsconfig.json frontend/vite.config.ts frontend/index.html frontend/
COPY frontend/src frontend/src
COPY frontend/public frontend/public
ARG VITE_API_BASE_URL=/api
ARG VITE_PUBLIC_WEB_ORIGIN=
RUN npm run build --workspace frontend

FROM nginx:stable-alpine AS runtime
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 3000
