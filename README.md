# 老头监控器 (TT Monitor / Laotou Monitor)

**简体中文** | [English](./README_EN.md)

跨平台（macOS & Windows）**无广告多画面直播监控客户端**，支持 **油管（YouTube） / 斗鱼 / 虎牙 / B站**。

## 核心特性
- **0 广告纯净看播**：
  - B站 / 斗鱼 / 虎牙直链提取真实 FLV/HLS 直播流，本地反代注入防盗链头播放——天然无贴片广告、无弹窗与礼物特效干扰。
  - 油管使用 `youtube-nocookie` 无 Cookie 官方嵌入播放器，联动全局静音/独奏/音量控制；Electron 主进程内置 `webRequest` 广告与追踪请求拦截器。
- **双模式多画面舞台**：
  - **智能多宫格**：支持 `自动 / 1 / 2 / 1+2 / 2×2 / 1+3 / 2×3 / 3×3`，拖拽互换位置、从侧栏直接拖入指定窗口、一键设主屏、副屏自动降画质省流。
  - **自由拖拽画布**：任意拖动定位、右下角缩放宽高、点击置顶叠放（画中画）、一键「自动铺满整理」。
  - **布局预设**：可将当前宫格或自由画布位置保存为命名预设，随时一键切换。
- **独奏 / 多路混音双音频模式**：
  - **独奏模式**：点击窗口音频图标或按键盘 `1–9`，只听这一路直播声音，其余自动静音。
  - **多路混音**：顶部工具栏一键切换多路混音，支持同时收听多个直播间并独立开关每路声音。
- **轻量实时弹幕（纯净过滤 + 样式调节）**：内置 B站 / 斗鱼 / 虎牙 WebSocket 实时弹幕滚屏，支持自定义弹幕字号、透明度与显示区域（1/4 屏 / 半屏 / 3/4 屏 / 全屏）及自动去重；油管支持展开直播聊天室；默认开启纯净模式过滤广告/刷屏/进场/礼物消息。
- **四平台搜索 · 两级分组整理 & 跨设备同步**：支持按昵称/关键词全网搜索四平台主播/频道或粘贴链接自动识别；支持 **两级可折叠分组抽屉（父分组 + 子分组 + 可选标识色）**、拖拽归组、右键移组、批量选人与按分组一键拉全开播；配置导出默认剔除凭证并支持加密存储。

## 常用快捷键
| 按键 | 功能 |
| :--- | :--- |
| `1` – `9` | 独奏对应编号窗口的声音 |
| `M` | 全局静音 / 恢复声音 |
| `B` | 展开 / 收起左侧主播栏 |
| `D` | 全局开启 / 关闭弹幕 |
| `F` | 进入 / 退出影院全屏模式 |

## 快速启动
### 桌面客户端模式（推荐）
```bash
npm install
npm run build
npm run start:electron
```
- macOS 可直接双击 `start-mac.command`
- Windows 可直接双击 `start-win.bat`

### 浏览器 Web 模式
```bash
npm run build
npm run start:web
# 浏览器访问 http://127.0.0.1:17890
```

## 打包为独立安装包
- macOS 一键打包安装（推荐在 Mac 上双击）：
  双击 `build-mac.command` 自动完成安装、测试与打包并打开 `.dmg` 镜像；或手动执行：
  ```bash
  npm run dist:mac
  ```
- macOS 免打包目录（快速测试）：
  ```bash
  npm run pack:mac
  ```
- Windows（`.exe` NSIS 安装器 + 便携版，请在 Windows 环境下或 CI 中执行）：
  ```bash
  npm run dist:win
  ```
- **GitHub Actions 双端自动发版**：仓库内置 `.github/workflows/release.yml`，推送 `v*` 标签或手动触发 `workflow_dispatch` 即可在云端同时产出 macOS（Apple Silicon + Intel `.dmg` / `.zip`）与 Windows（`.exe`）安装包。

安装包输出在 `release/` 目录。

## 代理与高画质 Cookie
点击右上角「设置」：
- **油管代理**：支持「跟随系统」「直连」「自定义 HTTP/SOCKS5 代理（如 `http://127.0.0.1:7890` 或 `socks5://127.0.0.1:1080`）」，内置「测试油管连通」按钮。
- **平台 Cookie（可选）**：仅保存在本机配置文件中（macOS: `~/Library/Application Support/laotou-monitor/config.json`，Windows: `%APPDATA%\laotou-monitor\config.json`），填入后可解锁更高画质。
