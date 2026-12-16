#!/usr/bin/env bash
# 启动 / 重启 meostock Web：FastAPI(:8765) + 大盘云图 Next(:8766)
# 可重复执行：先停掉上一实例，再启动（避免 EADDRINUSE / 误杀新进程）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

WEB_HOST="${WEB_HOST:-0.0.0.0}"
WEB_PORT="${WEB_PORT:-8765}"
DAPAN_PORT="${DAPAN_PORT:-8766}"
RUN_DIR="${ROOT}/data/run"
PIDFILE="${RUN_DIR}/run_web.pid"
DAPAN_PID=""
UVICORN_PID=""
OWNED=0

mkdir -p "${RUN_DIR}"

_pids_on_port() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null || true
  fi
}

_kill_pids() {
  local pid
  for pid in "$@"; do
    [[ -z "${pid}" ]] && continue
    kill "${pid}" 2>/dev/null || true
  done
  sleep 1
  for pid in "$@"; do
    [[ -z "${pid}" ]] && continue
    if kill -0 "${pid}" 2>/dev/null; then
      kill -9 "${pid}" 2>/dev/null || true
    fi
  done
}

free_port() {
  local port="$1"
  local label="${2:-port ${port}}"
  local pids
  pids="$(_pids_on_port "${port}")"
  [[ -z "${pids}" ]] && return 0
  echo "释放 ${label}（端口 ${port}）: ${pids}"
  # shellcheck disable=SC2086
  _kill_pids ${pids}
  local i
  for i in 1 2 3 4 5 6 7 8; do
    [[ -z "$(_pids_on_port "${port}")" ]] && return 0
    sleep 0.25
  done
  pids="$(_pids_on_port "${port}")"
  if [[ -n "${pids}" ]]; then
    echo "强制释放端口 ${port}: ${pids}"
    # shellcheck disable=SC2086
    _kill_pids ${pids}
    sleep 0.4
  fi
}

stop_previous_instance() {
  echo "重启前停止旧实例…"
  if [[ -f "${PIDFILE}" ]]; then
    local old
    old="$(tr -d '[:space:]' < "${PIDFILE}" || true)"
    if [[ -n "${old}" ]] && kill -0 "${old}" 2>/dev/null; then
      echo "停止旧 run_web pid=${old}"
      # 先发 TERM，让旧脚本走自己的 cleanup（只杀它的子进程）
      kill "${old}" 2>/dev/null || true
      local i
      for i in $(seq 1 20); do
        if ! kill -0 "${old}" 2>/dev/null; then
          break
        fi
        sleep 0.25
      done
      if kill -0 "${old}" 2>/dev/null; then
        echo "旧实例未退出，强制结束 pid=${old}"
        kill -9 "${old}" 2>/dev/null || true
      fi
    fi
    rm -f "${PIDFILE}"
  fi

  # 兜底：清端口与残留命令行进程
  free_port "${WEB_PORT}" "FastAPI"
  free_port "${DAPAN_PORT}" "大盘云图"
  if command -v pgrep >/dev/null 2>&1; then
    local extra
    extra="$(
      {
        pgrep -f "uvicorn server:app --host" 2>/dev/null || true
        pgrep -f "next start --hostname 127.0.0.1 --port ${DAPAN_PORT}" 2>/dev/null || true
        pgrep -f "next start --port ${DAPAN_PORT}" 2>/dev/null || true
      } | sort -u
    )"
    if [[ -n "${extra}" ]]; then
      echo "清理残留进程: ${extra}"
      # shellcheck disable=SC2086
      _kill_pids ${extra}
    fi
  fi
  free_port "${WEB_PORT}" "FastAPI"
  free_port "${DAPAN_PORT}" "大盘云图"
  echo "端口已空闲: ${WEB_PORT}, ${DAPAN_PORT}"
}

cleanup() {
  local code=$?
  # 只杀本脚本拉起的子进程，禁止再扫端口（避免误杀并发新实例）
  if [[ -n "${UVICORN_PID}" ]] && kill -0 "${UVICORN_PID}" 2>/dev/null; then
    kill "${UVICORN_PID}" 2>/dev/null || true
    wait "${UVICORN_PID}" 2>/dev/null || true
  fi
  if [[ -n "${DAPAN_PID}" ]] && kill -0 "${DAPAN_PID}" 2>/dev/null; then
    kill "${DAPAN_PID}" 2>/dev/null || true
    wait "${DAPAN_PID}" 2>/dev/null || true
  fi
  if [[ "${OWNED}" -eq 1 ]] && [[ -f "${PIDFILE}" ]]; then
    local cur
    cur="$(tr -d '[:space:]' < "${PIDFILE}" || true)"
    if [[ "${cur}" == "$$" ]]; then
      rm -f "${PIDFILE}"
    fi
  fi
  exit "${code}"
}
trap cleanup EXIT INT TERM

stop_previous_instance
echo $$ > "${PIDFILE}"
OWNED=1

# ---------- 构建检查 ----------
if [[ ! -f web/static/stock-sdk.mjs ]]; then
  echo "缺少 web/static/stock-sdk.mjs，正在安装并打包…"
  npm install stock-sdk@2.4.6 esbuild --no-fund --no-audit
  npx esbuild node_modules/stock-sdk/dist/index.js \
    --bundle --format=esm --platform=browser \
    --outfile=web/static/stock-sdk.mjs
fi

if [[ ! -f web/static/dashboard/index.html ]]; then
  echo "缺少 stock-dashboard 构建产物，正在构建…"
  "${ROOT}/scripts/build_dashboard.sh"
fi

DAPAN_SRC="${ROOT}/apps/a-share-heatmap"
if [[ ! -d "${DAPAN_SRC}/.next" ]]; then
  echo "缺少大盘云图构建产物，正在构建…"
  "${ROOT}/scripts/build_dapan.sh"
fi

# ---------- 启动大盘云图 ----------
if [[ -d "${DAPAN_SRC}/.next" ]]; then
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "警告: 未找到 pnpm，跳过大盘云图子进程（/dapan/ 将返回 503）"
  else
    echo "启动大盘云图 Next.js → http://127.0.0.1:${DAPAN_PORT}/dapan/"
    (
      cd "${DAPAN_SRC}"
      exec pnpm exec next start --hostname 127.0.0.1 --port "${DAPAN_PORT}"
    ) &
    DAPAN_PID=$!
    export DAPAN_UPSTREAM="http://127.0.0.1:${DAPAN_PORT}"
    for _ in $(seq 1 60); do
      if curl -sf -o /dev/null "http://127.0.0.1:${DAPAN_PORT}/dapan/" 2>/dev/null; then
        echo "大盘云图已就绪"
        break
      fi
      if ! kill -0 "${DAPAN_PID}" 2>/dev/null; then
        echo "警告: 大盘云图进程已退出，/dapan/ 将返回 503"
        DAPAN_PID=""
        break
      fi
      sleep 1
    done
  fi
fi

# ---------- Python 环境 ----------
if [[ -d .venv310 ]]; then
  # shellcheck disable=SC1091
  source .venv310/bin/activate
elif [[ -d .venv ]]; then
  # shellcheck disable=SC1091
  source .venv/bin/activate
else
  echo "未找到虚拟环境，使用系统 Python 启动（需已安装 fastapi uvicorn）"
fi

python - <<'PY' >/dev/null 2>&1 || pip install -q fastapi uvicorn yfinance
import subprocess
import sys

import fastapi, uvicorn  # noqa: F401

try:
    import yfinance  # noqa: F401
except ImportError:
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "yfinance"])

if sys.version_info < (3, 10):
    try:
        import eval_type_backport  # noqa: F401
    except ImportError:
        subprocess.check_call(
            [sys.executable, "-m", "pip", "install", "-q", "eval_type_backport"]
        )
PY

if [[ -f "${ROOT}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${ROOT}/.env"
  set +a
fi

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"

export PYTHONPATH="${ROOT}/web:${PYTHONPATH:-}"
cd "${ROOT}/web"
echo ""
echo "服务已就绪（Ctrl+C 停止全部）· 监听 ${WEB_HOST}:${WEB_PORT}"
echo "  本机:"
echo "    K 线:     http://127.0.0.1:${WEB_PORT}/"
echo "    看板:     http://127.0.0.1:${WEB_PORT}/dashboard/"
echo "    行情:     http://127.0.0.1:${WEB_PORT}/dashboard/quotes"
echo "    大盘云图: http://127.0.0.1:${WEB_PORT}/dapan/"
echo "    涨停复盘: http://127.0.0.1:${WEB_PORT}/fupan"
echo "    插件中转: http://127.0.0.1:${WEB_PORT}/xnge/"
if [[ -n "${LAN_IP}" ]]; then
  echo "  局域网:"
  echo "    http://${LAN_IP}:${WEB_PORT}/"
  echo "    http://${LAN_IP}:${WEB_PORT}/dashboard/quotes"
fi
echo "  公网(frp): http://117.72.44.160:53076/"
echo ""

python -m uvicorn server:app --host "${WEB_HOST}" --port "${WEB_PORT}" &
UVICORN_PID=$!
wait "${UVICORN_PID}"
