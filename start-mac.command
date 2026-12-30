#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NVM_NODE="$(find "$HOME/.nvm/versions/node" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1 || true)"
  if [ -n "$LATEST_NVM_NODE" ] && [ -d "$LATEST_NVM_NODE/bin" ]; then
    export PATH="$LATEST_NVM_NODE/bin:$PATH"
  fi
fi

echo "====================================="
echo "  正在启动 老头监控器 (macOS)"
echo "====================================="

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js 或 npm，请先安装 Node.js 22 LTS。"
  read -r -p "按回车键关闭窗口..."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "首次运行，正在安装依赖..."
  npm install
fi

if [ ! -f "dist/index.html" ] || [ ! -f "dist-electron/electron/main.js" ]; then
  echo "正在构建应用..."
  npm run build
fi

npm run start:electron
