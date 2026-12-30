@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo =====================================
echo   正在启动 老头监控器 (Windows)
echo =====================================

if not exist "node_modules" (
  echo 首次运行，正在安装依赖...
  call npm install
)

if not exist "dist\index.html" (
  echo 正在构建前端...
  call npm run build:web
)

if not exist "dist-electron\electron\main.js" (
  echo 正在构建桌面端服务...
  call npm run build:node
)

call npm run start:electron
pause
