#!/bin/sh
set -eu

# 当前文件：启动本地构建的完整 Compose 堆栈并验证公开入口和网络隔离。
compose_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
sync_data_dir="$(mktemp -d)"

export FOLIA_IMAGE_NAMESPACE=folia-local
export FOLIA_STACK_VERSION=check
export FOLIA_SYNC_VERSION=check
export FOLIA_HTTP_BIND=127.0.0.1
export FOLIA_HTTP_PORT="${FOLIA_HTTP_PORT:-18080}"
export FOLIA_SYNC_BIND=127.0.0.1
export FOLIA_SYNC_PORT="${FOLIA_SYNC_PORT:-13000}"
export FOLIA_SYNC_DATA_DIR="$sync_data_dir"
export SYNC_TOKEN="${SYNC_TOKEN:-docker-smoke-token}"
# provider 与 AI 密钥固定下来，否则宿主机上碰巧存在的值会改变下面两条断言的预期。
export FOLIA_AI_PROVIDER=gemini
export GEMINI_API_KEY=
export OPENAI_API_KEY=

# 用函数包住 compose 文件参数，避免仓库路径含空格时被词分割。
compose() {
  docker compose -f "$compose_dir/compose.yaml" -f "$compose_dir/compose.build.yaml" "$@"
}

cleanup() {
  # sync-server 启动时会把 bind mount 的 /app/data 改为 node:node。
  # 清理前恢复为宿主用户，避免 /tmp 的 sticky bit 阻止 runner 删除临时目录。
  compose exec -T --user root sync-server \
    chown -R "$(id -u):$(id -g)" /app/data 2>/dev/null || true
  compose down --volumes --remove-orphans
  rm -rf "$sync_data_dir"
}
trap cleanup EXIT INT TERM

compose up -d --wait
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/healthz" >/dev/null
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/api/healthz" >/dev/null
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_SYNC_PORT/health" >/dev/null

# 校验 sync-server 的 SYNC_TOKEN 鉴权门禁以及 /state、/settings、/themes 业务读写持久化。
sync_base_url="http://127.0.0.1:$FOLIA_SYNC_PORT"

unauth_status="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' "$sync_base_url/state")"
if [ "$unauth_status" != "401" ]; then
  echo "sync-server /state without Authorization expected 401, got $unauth_status" >&2
  exit 1
fi

wrong_token_status="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
  -H 'Authorization: Bearer wrong-smoke-token' "$sync_base_url/state")"
if [ "$wrong_token_status" != "401" ]; then
  echo "sync-server /state with wrong token expected 401, got $wrong_token_status" >&2
  exit 1
fi

state_body="$(curl --fail --silent --show-error \
  -H "Authorization: Bearer $SYNC_TOKEN" "$sync_base_url/state")"
if ! printf '%s' "$state_body" | grep -q '"schemaVersion":1'; then
  echo "sync-server /state did not return schemaVersion: $state_body" >&2
  exit 1
fi

put_settings_body="$(curl --fail --silent --show-error \
  -X PUT \
  -H "Authorization: Bearer $SYNC_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"schemaVersion":1,"updatedAt":"2026-01-01T00:00:00.000Z","data":{"smokeTest":true}}' \
  "$sync_base_url/settings")"
if ! printf '%s' "$put_settings_body" | grep -q '"ok":true'; then
  echo "sync-server PUT /settings failed: $put_settings_body" >&2
  exit 1
fi

get_settings_body="$(curl --fail --silent --show-error \
  -H "Authorization: Bearer $SYNC_TOKEN" "$sync_base_url/settings")"
if ! printf '%s' "$get_settings_body" | grep -q '"smokeTest":true'; then
  echo "sync-server GET /settings did not return persisted settings: $get_settings_body" >&2
  exit 1
fi

put_themes_body="$(curl --fail --silent --show-error \
  -X POST \
  -H "Authorization: Bearer $SYNC_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"themes":[{"fingerprint":"smoke-fp-1","theme":{"accent":"#123456"},"source":"manual","updatedAt":"2026-01-01T00:00:01.000Z"}]}' \
  "$sync_base_url/themes/put")"
if ! printf '%s' "$put_themes_body" | grep -q '"savedCount":1'; then
  echo "sync-server POST /themes/put failed: $put_themes_body" >&2
  exit 1
fi

get_themes_body="$(curl --fail --silent --show-error \
  -X POST \
  -H "Authorization: Bearer $SYNC_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"fingerprints":["smoke-fp-1"]}' \
  "$sync_base_url/themes/get")"
if ! printf '%s' "$get_themes_body" | grep -q '"fingerprint":"smoke-fp-1"' \
  || ! printf '%s' "$get_themes_body" | grep -q '"accent":"#123456"'; then
  echo "sync-server POST /themes/get did not return persisted theme: $get_themes_body" >&2
  exit 1
fi
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/" | grep -q '<div id="root"></div>'
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/runtime-config.js" | grep -q 'aiProvider:"gemini",deployment:"docker"'
# 冒烟环境不填 NAVIDROME_*：端点必须可达且明确返回未配置。
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/api/navidrome-preset" | grep -q '"configured":false'
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/netease/" >/dev/null
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/kugou/" >/dev/null
# QQ 用 /login/status 而不是 /：它只读进程内会话状态，不会建立 QR session 或注册装置。
curl --fail --silent --show-error "http://127.0.0.1:$FOLIA_HTTP_PORT/qq/login/status" >/dev/null

# 分词端点走 Edge 风格适配器。没有密钥时它必然报缺 key，而这条错误只有在请求体被正确解析、
# 一路走到 shared/lyricSegmentationService.mjs 之后才会出现，所以它同时验证了适配器本身。
segment_body="$(curl --silent --show-error \
  -X POST -H 'Content-Type: application/json' --data '{"lines":["测试"]}' \
  "http://127.0.0.1:$FOLIA_HTTP_PORT/api/segment-lyrics")"
if ! printf '%s' "$segment_body" | grep -q 'GEMINI_API_KEY is not configured'; then
  echo "/api/segment-lyrics did not reach the segmentation service: $segment_body" >&2
  exit 1
fi

for service in backend netease-api kugou-api qq-api; do
  container_id="$(compose ps -q "$service")"
  bindings="$(docker inspect "$container_id" --format '{{json .HostConfig.PortBindings}}')"
  if [ "$bindings" != "{}" ] && [ "$bindings" != "null" ]; then
    echo "$service unexpectedly publishes a host port" >&2
    exit 1
  fi
done

sync_networks="$(docker inspect folia-sync-server-1 --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}')"
if printf '%s' "$sync_networks" | grep -q 'folia-internal'; then
  echo "sync-server must not join the Web internal network" >&2
  exit 1
fi