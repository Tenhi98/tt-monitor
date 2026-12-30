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

cleanup() {
  echo ""
  read -r -p "按回车键关闭窗口..."
}
trap cleanup EXIT

echo "========================================="
echo "  正在构建 老头监控器 macOS 安装包 (1.3.0)"
echo "========================================="

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js 或 npm。"
  echo "请先安装 Node.js 22 LTS（官网 https://nodejs.org 或运行 brew install node）后重试。"
  exit 1
fi

echo "Node 版本: $(node -v) | npm 版本: $(npm -v)"
echo "[1/4] 安装依赖..."
npm install

echo "[2/4] 类型检查..."
npm run typecheck

echo "[3/4] 运行单元测试..."
npm test

echo "[4/4] 打包 macOS 安装镜像 (.dmg / .zip)..."
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac

echo ""
echo "✅ 打包完成！请将打开的 .dmg 中的「老头监控器.app」拖入「应用程序」替换旧版即可（本机配置与 Cookie 会自动保留）。"

DMG_FILE="$(ls -t release/*.dmg 2>/dev/null | head -n 1 || true)"
if [ -n "$DMG_FILE" ]; then
  open "$DMG_FILE"
else
  open release
fi
