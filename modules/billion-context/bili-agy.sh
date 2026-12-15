#!/usr/bin/env bash
# agent-skills: bili-agy
set -euo pipefail

proxy="${BILI_UPSTREAM_PROXY:-${HTTPS_PROXY:-${https_proxy:-${HTTP_PROXY:-${http_proxy:-}}}}}"
if [ -z "$proxy" ]; then exec bili antigravity -- "$@"; fi

# bili 0.1.219 会清除 agy 的代理变量，身份检查不走 CLOUD_CODE_URL。
export BILI_UPSTREAM_PROXY="$proxy" BILI_CLIENT_BIN=/bin/sh
export AGY_HTTP_PROXY="${HTTP_PROXY:-${http_proxy:-$proxy}}" AGY_HTTPS_PROXY="${HTTPS_PROXY:-${https_proxy:-$proxy}}"
export AGY_NO_PROXY="${NO_PROXY:-${no_proxy:-}}"
# shellcheck disable=SC2016  # 由子进程展开，不能把代理凭据拼进 argv。
exec bili antigravity -- -c '
  export HTTP_PROXY="$AGY_HTTP_PROXY" HTTPS_PROXY="$AGY_HTTPS_PROXY"
  export NO_PROXY="localhost,127.0.0.1,::1,$AGY_NO_PROXY"
  exec agy "$@"
' agy "$@"
