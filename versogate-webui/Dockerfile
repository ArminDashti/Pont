FROM node:24-bookworm-slim AS build
ARG VITE_BASE=/
ARG VITE_VERSOGATE_API_BASE_URL=/api
ARG VITE_VERSOGATE_API_HOST=
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY versogate-webui versogate-webui
RUN pnpm install --filter @versogate/webui... \
 && if [ -z "$VITE_VERSOGATE_API_HOST" ]; then unset VITE_VERSOGATE_API_HOST; fi \
 && VITE_BASE=$VITE_BASE VITE_VERSOGATE_API_BASE_URL=$VITE_VERSOGATE_API_BASE_URL pnpm --filter @versogate/webui run build

FROM nginx:alpine
COPY versogate-webui/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/versogate-webui/dist /usr/share/nginx/html
EXPOSE 80
