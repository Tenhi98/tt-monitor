# TT Monitor / Laotou Monitor (老头监控器)

[简体中文](./README.md) | **English**

A cross-platform (macOS & Windows), **ad-free multi-stream live monitoring desktop client** supporting **YouTube / Douyu / Huya / Bilibili**.

## Key Features
- **Ad-Free Direct Playback**:
  - Extracts real FLV/HLS stream URLs from Bilibili, Douyu, and Huya and streams them through a local HMAC-signed, DNS-pinned, Cookie-isolated proxy—free of pre-roll ads, popups, and gift effects.
  - Embeds YouTube via `youtube-nocookie` synced with global mute/solo/mix/volume controls, paired with a main-process `webRequest` ad/tracker blocker.
- **Dual-Mode Multi-Screen Stage & Unified Fullscreen**:
  - **Smart Grid**: Supports `Auto / 1 / 2 / 1+2 / 2×2 / 1+3 / 2×3 / 3×3`, drag-to-swap tiles, drag streamers directly onto slots, promote to main screen, and automatic lower quality for secondary screens.
  - **Free-Drag Canvas**: Freely drag and resize windows, bring-to-front Picture-in-Picture stacking, and one-click auto-tile cleanup.
  - **Layout Presets & Persistent Sidebar**: Save and switch named grid or canvas layouts; sidebar stays accessible in unified Web/OS fullscreen (`B` to toggle).
- **Flexible Audio Modes (Solo & Multi-Stream Mix)**:
  - **Solo Mode**: Click a tile's audio button or press `1–9` to listen exclusively to one stream while muting others.
  - **Multi-Stream Mix Mode**: Toggle mix mode in the top bar to hear two or more live streams at once with independent per-tile mute controls.
- **Customizable Live Danmaku (Clean Filter)**:
  - Real-time WebSocket danmaku overlay for Bilibili / Douyu / Huya with duplicate suppression, plus live chat popout support for YouTube.
  - Built-in Pure Mode filters out gift banners, entry notices, and spam; customize font size, opacity, and screen display area (`1/4` / `1/2` / `3/4` / `Full`).
- **4-Platform Search & Two-Level Collapsible Group Drawers**:
  - Search streamers and YouTube channels directly across all 4 platforms inside the Add Streamer modal, or paste URLs / shorthands (`bili:`, `dy:`, `hy:`, `@handle`).
  - Organize streamers into **two-level collapsible drawers** (parent groups + sub-groups) with optional 8-color indicators, **drag-and-drop to group**, **right-click quick move**, **batch member picker**, and **per-group one-click open live** (parent groups automatically pull live streams from sub-groups too).
- **Encrypted Local Config & Sync**:
  - Platform cookies are encrypted locally on disk and automatically stripped when exporting JSON configs so you can safely share streamer lists across Windows and macOS.

## Keyboard Shortcuts
| Key | Action |
| :--- | :--- |
| `1` – `9` | Switch solo audio (or toggle tile audio in Mix mode) |
| `M` | Global mute / unmute |
| `B` | Toggle left streamer sidebar |
| `D` | Global toggle danmaku overlay |
| `F` | Enter / exit cinema fullscreen |

## Quick Start
### Desktop Client (Recommended)
```bash
npm install
npm run build
npm run start:electron
```
- **macOS**: Double-click `start-mac.command`
- **Windows**: Double-click `start-win.bat`

### Browser Web Mode
```bash
npm run build
npm run start:web
# Open http://127.0.0.1:17890 in your browser
```

## Building Standalone Packages
- **macOS One-Click Build** (recommended on macOS):
  Double-click `build-mac.command` after unzipping to install dependencies, run checks/tests, and build `.dmg` / `.zip`, or run manually:
  ```bash
  npm run dist:mac
  ```
- **macOS Unpacked App** (quick local test):
  ```bash
  npm run pack:mac
  ```
- **Windows** (NSIS installer + Portable `.exe`, run on Windows or CI):
  ```bash
  npm run dist:win
  ```
- **GitHub Actions Cross-Platform Releases**: Pushing a `v*` tag or manually triggering `.github/workflows/release.yml` builds both macOS (Apple Silicon + Intel `.dmg` / `.zip`) and Windows (`.exe`) packages automatically.

Build outputs are placed in `release/`.

## Proxy & High-Quality Cookies
Click **Settings (设置)** in the top-right bar:
- **YouTube Proxy**: Choose **System**, **Direct**, or **Custom HTTP/SOCKS5** (e.g., `http://127.0.0.1:7890` or `socks5://127.0.0.1:1080`) with a built-in connectivity test button.
- **Platform Cookies (Optional)**: Stored encrypted only in your local config file (macOS: `~/Library/Application Support/laotou-monitor/config.json`, Windows: `%APPDATA%\laotou-monitor\config.json`) to unlock higher stream qualities and danmaku sending.
