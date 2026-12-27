# Changelog

All notable changes to **Desk Hub** are documented in this file.

## [3.7.0] - 2026-12-27

### Added
- **Shared Life-Memory Folder Sync (`GET /api/memory`, `POST /api/memory/append`)**: Safely exposes a local Markdown folder (default `~/Documents/DeskMemory`, configurable via `DESK_MEMORY_DIR`) with change-fingerprint `memoryMeta` in `/api/status` and path-validated memo appending — allowing desktop assistants with file access (such as Muse) and `Desk Core` to share schedules, preferences, and memos bidirectionally while keeping `Desk Hub` 100% zero-dependency.
- **Muse URI Launch Alias**: Added `muse` (`hatch:`) to the safe built-in launcher whitelist.

## [3.6.2] - 2026-12-27

### Added
- **Safe PC URL & Whitelisted App Launcher (`open-url:*`, `launch-app:*`, `pc-url` macro)**: Added strictly validated `http/https` browser launcher and built-in Windows tool / app-alias whitelist (invoked via `explorer.exe` without shell parsing) on `POST /api/action` and `customActions`, keeping Desk Hub 100% zero-dependency while enabling one-tap or remote Desk Core voice launching (e.g. Bilibili, YouTube, GitHub, Calculator, Snipping Tool, Task Manager, Steam, VS Code, and user-defined custom macros).

## [3.6.1] - 2026-12-26

### Improved
- **Adaptive Low-Power Polling**: Dynamically scales status polling intervals by screen/host state (`2.5s` active → `15s` StandBy → `30s` host offline/sleeping → completely paused with `0` wakeups when tab is hidden), dramatically reducing tablet battery drain.
- **StandBy Ultra-Low-FPS Mode**: Automatically hides per-second clock updates during anti-burn-in StandBy (`~0.02 FPS`) and switches drift animation from continuous `6.5s` every `45s` to crisp `0.35s` every `90s`.

## [3.6.0] - 2026-12-25

### Added
- **5 Zero-Overhead Color Themes**: Deep Ocean, **OLED True Black (`#000`)**, Warm Amber, Aurora Green, and Cyber Violet via pure CSS variables (`?theme=<name>` query preview supported).
- **Clock Preferences**: Added 12/24-hour toggle (`AM/PM`), **Hide Seconds** ultra-low-power mode (`~0.02 FPS` idle by skipping unchanged per-second DOM writes), and zero-dependency native Chinese Lunar Calendar (`Intl.DateTimeFormat('zh-CN-u-ca-chinese')`).
- **Custom Quick Macros (Mini Stream Deck)**: Safe server-validated `POST /api/custom-action` supporting up to 6 customizable buttons (Home Assistant / smart-home webhooks, safe Windows shortcuts like Snipping Tool / Sound Settings / Calculator / Task Manager, non-shell app/URI launch, and tablet links) with a visual editor in Settings.
- **Real-Time Network Throughput**: Native low-overhead `netstat -e` sampling (with 32-bit unsigned counter wraparound handling) shown in Hardware Details with live sparkline, and automatically displayed on the 2nd dock tile on hosts without a detected GPU.
- **Native Tablet Touch Gestures & Desktop Shortcuts**: Right-edge swipe left opens drawer, drawer swipe right closes, immersive stage horizontal swipe skips tracks; keyboard shortcuts (`Space`, `M`, `N`, `S`, `F`, `ArrowLeft/Right`, `Escape`).
- **Graceful Host Sleep / Offline Banner**: Softly dims hardware dock and shows a clean reconnecting indicator when host sleeps/restarts for >10s, auto-restoring on wake.
- **Windows System Tray App (`tray.ps1`, `start-tray.vbs`, `tray.bat`)**: Zero-dependency native WinForms tray icon with right-click menu (QR Connect, Open UI, Demo Mode, Restart, Firewall, Autostart toggle, Stop & Exit).
- **GitHub Pages Live Demo Workflow & Community Infra**: Added `.github/workflows/pages.yml` to auto-deploy `public/` as a zero-install Live Demo, `.github/ISSUE_TEMPLATE/`, and Snapdragon 660 empirical cooling benchmarks in bilingual READMEs.

## [3.5.0] - 2026-12-24
- True proportional `rem` scaling (`960×600` landscape / `430×760` portrait), modular frontend split (`index.html`, `style.css`, `app.js`), zero-dependency QR code generator (`qr.js`, `/qr`), `?demo=1` interactive demo mode, bilingual i18n (简体中文 / English), automatic drive & non-NVIDIA GPU detection, smart optional service hiding, and Windows one-click helper scripts.

## [3.4.0] - 2026-12-24
- Full open-source sanitization, 3-tab Settings Center, optional `DESK_HUB_TOKEN` auth, graceful `node:sqlite` fallback, and gitignored `public/local-theme.css`.

## [3.3.0] - 2026-12-24
- Immersive Music Stage (`🎵 沉浸`), Scheduled Night Dimming (`23:00–07:00`), Screen Wake Lock, and banner `✕` / swipe-up dismiss.

## [3.2.0] - 2026-12-24
- Empirical Snapdragon 660 low-temperature optimization (`170%–233% CPU / 27 FPS / 43°C` → `22% CPU / 1.5 FPS / 40°C`).
