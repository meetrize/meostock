#!/usr/bin/env bash
# 构建 apps/stock-dashboard → web/static/dashboard（base=/dashboard/）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${ROOT}/apps/stock-dashboard"
OUT="${ROOT}/web/static/dashboard"

if [[ ! -d "${SRC}" || ! -f "${SRC}/package.json" ]]; then
  echo "缺少看板源码: ${SRC}"
  echo "请从 Git 克隆完整仓库（源码在 apps/stock-dashboard，不再使用 vendor/）。"
  exit 1
fi

cd "${SRC}"

# Cursor / 非登录终端有时缺 Homebrew PATH；外接卷卸载后旧 PATH 也会失效
_ensure_node_path() {
  local candidates=(
    "${HOME}/homebrew/opt/node@22/bin"
    "${HOME}/homebrew/bin"
    "/Volumes/SSD4T/dev/homebrew/opt/node@22/bin"
    "/Volumes/SSD4T/dev/homebrew/bin"
    "/opt/homebrew/bin"
    "/usr/local/bin"
  )
  local d
  for d in "${candidates[@]}"; do
    if [[ -d "${d}" ]]; then
      case ":${PATH}:" in
        *":${d}:"*) ;;
        *) PATH="${d}:${PATH}" ;;
      esac
    fi
  done
  export PATH
}

_ensure_node_path

if ! command -v pnpm >/dev/null 2>&1; then
  echo "需要 pnpm（Node >= 22）。当前 PATH 找不到 pnpm。"
  echo "可试: export PATH=\"\$HOME/homebrew/opt/node@22/bin:\$HOME/homebrew/bin:\$PATH\""
  echo "或: npm i -g pnpm"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node >= 22。当前 PATH 找不到 node。"
  echo "可试: export PATH=\"\$HOME/homebrew/opt/node@22/bin:\$PATH\""
  exit 1
fi

echo "使用: $(command -v pnpm) ($(pnpm -v)) · node $(node -v)"

if [[ ! -d node_modules ]]; then
  echo "安装看板依赖…"
  pnpm install --frozen-lockfile
fi

echo "构建 stock-dashboard（base=/dashboard/）…"
VITE_BASE_URL=/dashboard/ pnpm build

rm -rf "${OUT}"
mkdir -p "${OUT}"
cp -R "${SRC}/dist/." "${OUT}/"
# 入口 HTML 加禁止缓存标记，降低「Importing a module script failed」概率
python3 -c "
from pathlib import Path
html = Path('${OUT}') / 'index.html'
text = html.read_text(encoding='utf-8')
meta = '<meta http-equiv=\"Cache-Control\" content=\"no-store\" />\n    '
if 'no-store' not in text:
    text = text.replace('<head>', '<head>\n    ' + meta, 1)
    html.write_text(text, encoding='utf-8')
"
echo "已输出 → ${OUT}"
echo "访问: http://127.0.0.1:8765/dashboard/"
