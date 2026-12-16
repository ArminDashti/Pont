FROM node:24-bookworm-slim AS build
ARG VITE_BASE=/
ARG VITE_THEMISGATE_API_BASE_URL=/api
ARG VITE_THEMISGATE_API_HOST=
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY themisgate-webui themisgate-webui
RUN pnpm install --filter @themisgate/webui... \
 && if [ -z "$VITE_THEMISGATE_API_HOST" ]; then unset VITE_THEMISGATE_API_HOST; fi \
 && VITE_BASE=$VITE_BASE VITE_THEMISGATE_API_BASE_URL=$VITE_THEMISGATE_API_BASE_URL pnpm --filter @themisgate/webui run build

FROM nginx:alpine
COPY themisgate-webui/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/themisgate-webui/dist /usr/share/nginx/html
EXPOSE 80
