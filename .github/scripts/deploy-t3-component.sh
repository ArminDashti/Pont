#!/usr/bin/env bash
# Deploy pont-api or pont-webui to Irancell-T3 from GitHub Actions.
# Uses the SERVER compose file in /cloud-admin/docker/pont as-is (it carries
# fixed IPs, networks and proxy env that the repo files lack — never overwrite
# its content, only update the service image tag). Builds on the runner, ships
# the image tar, tags the running image for rollback, backs up the SQLite DB
# before an API recreate, recreates only that one service, then health-checks
# it. Never touches other stacks on the host.
set -euo pipefail

COMPONENT="${1:?Usage: deploy-t3-component.sh api|webui}"
: "${T3_HOST:?T3_HOST secret is required}"
: "${T3_SSH_USER:?T3_SSH_USER secret is required}"
: "${T3_SSH_PORT:=22}"

SHA_SHORT="${GITHUB_SHA:-localsource}"
SHA_SHORT="${SHA_SHORT:0:7}"
WORKSPACE="${GITHUB_WORKSPACE:-$PWD}"
DEPLOY_DIR=/cloud-admin/docker/pont
COMPOSE_FILE=docker-compose.t3.yml
BACKUP_DIR=/cloud-admin/backups

DEPLOY_KEY="${HOME}/.ssh/deploy_key"
SSH_BASE=(ssh -i "$DEPLOY_KEY" -p "$T3_SSH_PORT" -o BatchMode=yes -o ConnectTimeout=30 -o StrictHostKeyChecking=yes)
SCP_BASE=(scp -i "$DEPLOY_KEY" -P "$T3_SSH_PORT" -o BatchMode=yes -o ConnectTimeout=30 -o StrictHostKeyChecking=yes)
REMOTE="${T3_SSH_USER}@${T3_HOST}"

case "$COMPONENT" in
  api)
    IMAGE=pont-api
    DOCKERFILE=pont-api/Dockerfile
    SERVICE=pont-api
    CONTAINER=pont-api
    HEALTH_URL="http://127.0.0.1:9880/health"
    ;;
  webui)
    IMAGE=pont-webui
    DOCKERFILE=pont-webui/Dockerfile
    SERVICE=pont-webui
    CONTAINER=pont-webui
    HEALTH_URL="http://127.0.0.1/"
    ;;
  *)
    echo "Unknown component: $COMPONENT" >&2
    exit 1
    ;;
esac

cd "$WORKSPACE"

echo ">> Building ${IMAGE}:${SHA_SHORT}"
docker build -f "$DOCKERFILE" -t "${IMAGE}:${SHA_SHORT}" -t "${IMAGE}:latest" .

TAR_NAME="${IMAGE}_${SHA_SHORT}.tar"
TAR_PATH="${RUNNER_TEMP:-/tmp}/${TAR_NAME}"
echo ">> Saving image to ${TAR_PATH}"
docker save -o "$TAR_PATH" "${IMAGE}:${SHA_SHORT}" "${IMAGE}:latest"

echo ">> Uploading image to ${T3_HOST}:${T3_SSH_PORT}"
"${SCP_BASE[@]}" "$TAR_PATH" "${REMOTE}:/tmp/${TAR_NAME}"
rm -f "$TAR_PATH"

# Server-side steps run as one stdin script (reliable on SSH :22 and :443 alike).
echo ">> Deploying ${SERVICE} on server"
"${SSH_BASE[@]}" "$REMOTE" \
  "IMAGE='${IMAGE}' SHA='${SHA_SHORT}' TAR='/tmp/${TAR_NAME}' SERVICE='${SERVICE}' CONTAINER='${CONTAINER}' COMPOSE_FILE='${COMPOSE_FILE}' HEALTH_URL='${HEALTH_URL}' BACKUP_DIR='${BACKUP_DIR}' DEPLOY_DIR='${DEPLOY_DIR}' bash -s" <<'REMOTE_EOF'
set -euo pipefail
cd "$DEPLOY_DIR"

[ -f "$COMPOSE_FILE" ] || { echo "ERR missing server compose file: $COMPOSE_FILE" >&2; exit 1; }

docker network inspect t3-net >/dev/null 2>&1 \
  || { echo "ERR external network t3-net missing" >&2; exit 1; }

# Rollback tag for the currently running image (no-op on first deploy).
CURRENT_IMAGE="$(docker inspect "$CONTAINER" --format '{{.Config.Image}}' 2>/dev/null || true)"
if [ -n "$CURRENT_IMAGE" ]; then
  docker tag "$CURRENT_IMAGE" "${IMAGE}:pre-${SHA}" 2>/dev/null || true
fi

# Back up the SQLite DB (with WAL sidecars) before the API is recreated.
if [ "$SERVICE" = "pont-api" ] && docker inspect "$CONTAINER" >/dev/null 2>&1; then
  TS="$(date +%Y%m%d-%H%M%S)"
  BDIR="${BACKUP_DIR}/pont-predeploy-${TS}-${SHA}"
  mkdir -p "$BDIR"
  docker cp "$CONTAINER:/data/pont.db" "$BDIR/pont.db" \
    || echo "WARN pont.db not copied (first deploy?)"
  docker cp "$CONTAINER:/data/pont.db-wal" "$BDIR/pont.db-wal" 2>/dev/null || true
  docker cp "$CONTAINER:/data/pont.db-shm" "$BDIR/pont.db-shm" 2>/dev/null || true
  cp "$COMPOSE_FILE" "$BDIR/" 2>/dev/null || true
  echo ">> DB backup: $BDIR"
fi

echo ">> Loading image"
docker load -i "$TAR"
rm -f "$TAR"

echo ">> Updating ${COMPOSE_FILE} image tag for ${SERVICE}"
cp "$COMPOSE_FILE" "${COMPOSE_FILE}.bak-pre-${SHA}"
sed -i -E "s|^([[:space:]]*image:[[:space:]]*)${IMAGE}:[^[:space:]]+|\1${IMAGE}:${SHA}|" "$COMPOSE_FILE"
grep -q "image: ${IMAGE}:${SHA}" "$COMPOSE_FILE" \
  || { echo "ERR failed to update image tag in ${COMPOSE_FILE}" >&2; exit 1; }

echo ">> Recreating ${SERVICE} (${IMAGE}:${SHA})"
docker compose -f "$COMPOSE_FILE" up -d --no-build --force-recreate "$SERVICE"

echo ">> Waiting for health: $HEALTH_URL"
for _ in $(seq 1 45); do
  if [ "$SERVICE" = "pont-api" ]; then
    STATE="$(docker inspect "$CONTAINER" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' 2>/dev/null || true)"
    if [ "$STATE" = "healthy" ]; then
      echo "OK ${SERVICE} healthy"
      exit 0
    fi
  else
    if docker exec "$CONTAINER" wget -qO- "$HEALTH_URL" >/dev/null 2>&1; then
      echo "OK ${SERVICE} healthy"
      exit 0
    fi
  fi
  sleep 2
done

echo "ERR ${SERVICE} did not become healthy; last logs:" >&2
docker logs --tail 50 "$CONTAINER" >&2 || true
exit 1
REMOTE_EOF

echo "OK ${COMPONENT} deployed (${IMAGE}:${SHA_SHORT})"
