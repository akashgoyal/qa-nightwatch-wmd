#!/usr/bin/env bash
set -euo pipefail

required() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    printf 'Missing required deployment setting: %s\n' "$name" >&2
    return 1
  fi
}

required QA_SSH_HOST
required QA_SSH_USER
required QA_SSH_KNOWN_HOSTS
required QA_BASE_URL_TEMPLATE
required QA_REGISTRY_USER
required QA_REGISTRY_TOKEN
required PR_NUMBER
required COMMIT_SHA
required IMAGE_REF

if [[ ! "$PR_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "PR_NUMBER must be numeric" >&2
  exit 1
fi
if [[ ! "$COMMIT_SHA" =~ ^[[:xdigit:]]{40}$ || "$IMAGE_REF" != *":$COMMIT_SHA" ]]; then
  echo "IMAGE_REF must be tagged with the exact 40-character COMMIT_SHA" >&2
  exit 1
fi

ssh_port="${QA_SSH_PORT:-22}"
port_base="${QA_PORT_BASE:-20000}"
if [[ ! "$ssh_port" =~ ^[0-9]+$ || ! "$port_base" =~ ^[0-9]+$ ]]; then
  echo "QA_SSH_PORT and QA_PORT_BASE must be numeric" >&2
  exit 1
fi
host_port=$((port_base + PR_NUMBER))
if (( host_port < 1024 || host_port > 65535 )); then
  echo "PR-derived QA port $host_port is outside the valid range" >&2
  exit 1
fi

qa_url="${QA_BASE_URL_TEMPLATE//\{port\}/$host_port}"
if [[ "$qa_url" == "$QA_BASE_URL_TEMPLATE" || ! "$qa_url" =~ ^https?://[^[:space:]]+$ ]]; then
  echo "QA_BASE_URL_TEMPLATE must be a URL containing the {port} placeholder" >&2
  exit 1
fi

container_name="qa-pr-${PR_NUMBER}"
volume_name="qa-pr-${PR_NUMBER}-data"
{
  printf 'PR_NUMBER=%q\n' "$PR_NUMBER"
  printf 'COMMIT_SHA=%q\n' "$COMMIT_SHA"
  printf 'IMAGE_REF=%q\n' "$IMAGE_REF"
  printf 'HOST_PORT=%q\n' "$host_port"
  printf 'CONTAINER_NAME=%q\n' "$container_name"
  printf 'VOLUME_NAME=%q\n' "$volume_name"
  printf 'REGISTRY_USER=%q\n' "$QA_REGISTRY_USER"
  printf 'REGISTRY_TOKEN=%q\n' "$QA_REGISTRY_TOKEN"
  cat <<'REMOTE_SCRIPT'
set -euo pipefail
printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io --username "$REGISTRY_USER" --password-stdin
docker pull "$IMAGE_REF"
docker volume create "$VOLUME_NAME" >/dev/null
if docker container inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
  docker rm --force "$CONTAINER_NAME" >/dev/null
fi
docker run --detach \
  --name "$CONTAINER_NAME" \
  --label "com.future-agi.qa.pr=$PR_NUMBER" \
  --label "com.future-agi.qa.commit=$COMMIT_SHA" \
  --restart unless-stopped \
  --publish "$HOST_PORT:8000" \
  --env APP_ENV=qa \
  --env DATABASE_PATH=/app/data/qa-loans.sqlite3 \
  --env MIN_CREDIT_SCORE=720 \
  --volume "$VOLUME_NAME:/app/data" \
  "$IMAGE_REF" >/dev/null
ready=false
for attempt in {1..30}; do
  if docker exec "$CONTAINER_NAME" python -c 'from urllib.request import urlopen; response = urlopen("http://127.0.0.1:8000/health", timeout=3); raise SystemExit(response.status != 200)' >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done
if [[ "$ready" != true ]]; then
  docker logs --tail 100 "$CONTAINER_NAME" >&2
  exit 1
fi
printf 'PR #%s commit %s is healthy at host port %s\n' "$PR_NUMBER" "$COMMIT_SHA" "$HOST_PORT"
REMOTE_SCRIPT
} | ssh -p "$ssh_port" \
  -o BatchMode=yes \
  -o StrictHostKeyChecking=yes \
  "$QA_SSH_USER@$QA_SSH_HOST" 'bash -s'

printf 'qa_url=%s\n' "$qa_url" >> "$GITHUB_OUTPUT"
