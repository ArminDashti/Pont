FROM node:24-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY packages/opencode-go packages/opencode-go
COPY versogate-api versogate-api
# hoisted: workspace deps land in the root node_modules as real directories, not symlinks to /repo
RUN pnpm install --filter @versogate/api... --node-linker=hoisted \
 && pnpm --filter @versogate/api run build

FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends openvpn iproute2 \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production VERSOGATE_PORT=9880 VERSOGATE_DB_PATH=/data/versogate.db
COPY --from=build /repo/versogate-api/dist ./dist
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/packages/opencode-go ./node_modules/@versogate/opencode-go
COPY --from=build /repo/versogate-api/package.json ./package.json
COPY scripts/entrypoint.sh /app/scripts/entrypoint.sh
RUN chmod +x /app/scripts/entrypoint.sh && mkdir -p /data /etc/openvpn/versogate && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 9880
ENTRYPOINT ["/app/scripts/entrypoint.sh"]
