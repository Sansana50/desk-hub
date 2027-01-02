<div align="center">

# Desk Hub

**Lightweight PC host agent for [Desk Core](https://github.com/Sansana50/desk-core) — also usable standalone as a zero-dependency desk display**  
Built for old tablets and secondary screens · Telemetry, SMTC media & notification bridge · Benchmarked low-heat rendering · QR pairing

[![Version](https://img.shields.io/badge/version-4.2.0-38bdf8?style=flat-square)](./CHANGELOG.md)
[![Desk Hub CI](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-34d399?style=flat-square)](#project-structure)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18.0.0-818cf8?style=flat-square)](#quick-start)
[![Platform](https://img.shields.io/badge/host-Windows%20%7C%20macOS%20%7C%20Linux-60a5fa?style=flat-square)](#quick-start)
[![License: MIT](https://img.shields.io/badge/license-MIT-f5b942?style=flat-square)](./LICENSE)

### [Interactive Live Demo (No Install Required)](https://sansana50.github.io/desk-hub/?demo=1)

[简体中文](./README.md) · **English** · [Changelog](./CHANGELOG.md)

</div>

---

## Scope & Positioning

- **Primary role**: Runs on your PC as the lightweight host agent for **[Desk Core](https://github.com/Sansana50/desk-core)**, exposing hardware telemetry, Windows SMTC media artwork/controls, system notifications with OTP extraction, clipboard sync, and allowlisted app launching.
- **Standalone use**: Can also be used on its own as a zero-npm-dependency browser dashboard for a spare tablet.
- **Boundaries & distinctions**:
  - `Desk Hub` is intentionally scoped down and feature-frozen on broad widget expansion. If you want a full-featured multi-platform widget deck (100+ widgets, visual drag-and-drop editor, AI coding quota/approval panels), check out mature projects such as `ersinkoc/phonebox` or `SuchByte/Macro-Deck`.
  - If you want an old tablet to keep running **24/7 even when your PC is turned off** with on-device offline wake words and reminders, see **[Desk Core](https://github.com/Sansana50/desk-core)**.
  - This is a pure Node.js + Web software agent, unrelated to the ESP32-S3 hardware project `zacharyinserra/deskhub`.

---

## Screenshots

| StandBy Minimalist Clock (16:10 Tablet) | Full-Viewport Vinyl Music Stage (Zero CSS Blur) |
| :---: | :---: |
| ![Main Clock Dashboard](./docs/screenshots/main-clock.png) | ![Immersive Music Stage](./docs/screenshots/immersive-music.png) |

| 3D Mechanical Split-Flap Clock | Minimal Analog Split |
| :---: | :---: |
| ![3D Mechanical Flip Clock](./docs/screenshots/face-flip.png) | ![Minimal Analog Split](./docs/screenshots/face-analog.png) |

| Unified Notification Drawer (Highlight + 1-Tap OTP) | Settings Center (Faces, Themes, Macros & QR) |
| :---: | :---: |
| ![Notification Drawer](./docs/screenshots/notifications-drawer.png) | ![Settings Center](./docs/screenshots/settings-center.png) |

<details>
<summary><b>More themes (OLED True Black / Warm Amber Flip) & Portrait Layout</b></summary>
<br/>

| OLED True Black (`#000`) | Warm Amber Mechanical Flip |
| :---: | :---: |
| ![OLED True Black](./docs/screenshots/theme-oled.png) | ![Warm Amber](./docs/screenshots/theme-amber.png) |

<p align="center">
  <img src="./docs/screenshots/portrait-mobile.png" alt="Portrait Proportional Layout" width="320" />
</p>
</details>

---

## Real-Device Low-Heat Benchmark (Snapdragon 660 · Mi Pad 4)

To keep older tablets cool during always-on display, the frontend avoids `backdrop-filter` and CSS `filter: blur()` (album ambient tints are pre-baked once per track change on a `24×24` offscreen `<canvas>`), updates progress bars via `transform: scaleX()`, and suspends animations when drawers are closed. Measured on a 2018 Xiaomi Mi Pad 4 (Snapdragon 660 / Adreno 512, 1920×1200, Via Browser fullscreen):

| Mode | WebView + Compositor CPU | Measured FPS | Battery Temp | Notes |
|---|---:|---:|---:|---|
| Before optimization (blurs + off-screen animations) | `169.8%` – `232.8%` | `17.3` – `27.1 FPS` | `43.0°C` | GPU saturated |
| **Optimized (Default with Seconds)** | **`22.0%`** (**-87%**) | **`1.5 FPS`** | **`40.0°C`** | Cool steady idle |
| **Hide Seconds Mode (1 paint/min)** | **Ultra-low** | **`~0.02 FPS`** | **Cooler** | Suited for 24/7 clock |

---

## Key Capabilities

- **PC Telemetry & Media Bridge**: Collects CPU, RAM, drives, GPU, and network throughput. On Windows, a single resident `host-agent.ps1` pipe handles SMTC artwork, media keys, volume, and clipboard RPC instead of spawning PowerShell per request; basic host support is also available for macOS and Linux.
- **Borderless Faces & Proportional Scaling**: Root `rem` scaling (`85%–122%` adjustable) with 3 clock faces (Minimal, 3D Split-Flap, Analog Split; tap clock or press `C`) and 5 CSS-variable themes including true `#000` OLED Black.
- **Notification Inbox & OTP Copy**: Reads Windows Toast notifications on Node `>= 22.5` (`node:sqlite`, graceful fallback on older Node) and accepts `/api/notify` webhooks, extracting 4–8 digit verification codes for one-tap clipboard copy.
- **Compact Macros & JSON Widgets**: Up to 6 control macros (webhooks, allowlisted host apps/URLs, tablet links) and 4 server-cached JSON metric tiles.
- **QR Pairing with Embedded Token**: Built-in terminal QR code, `/qr` pairing page, and Windows tray app (`tray.bat`). When `DESK_HUB_TOKEN` is set, QR codes shown in the terminal or on localhost embed the token automatically for zero-typing pairing.

---

## Quick Start

1. **Clone & Start**
   ```powershell
   git clone https://github.com/Sansana50/desk-hub.git
   cd desk-hub
   npm start
   ```
   *(On Windows, double-click **`tray.bat`** for a system tray icon or **`start.bat`** for a foreground terminal with a QR code.)*

2. **Allow Windows Firewall**: Double-click **`allow-firewall.bat`** (or run `npm run firewall`) to allow private LAN & Tailscale subnets on TCP ports `8899` (Desk Hub) and `8898` (Wake Guard).

3. **Pair Your Tablet**: Scan the QR code in the terminal or at `http://127.0.0.1:8899/qr`.

---

## Webhook Push API (`/api/notify`)

Supports `POST JSON`, `POST application/x-www-form-urlencoded`, and `GET` query params (`source`/`app`/`from`, `title`/`subject`, `body`/`content`/`message`/`msg`/`text`).

```bash
curl -X POST http://127.0.0.1:8899/api/notify \
  -H "Content-Type: application/json" \
  -H "X-DeskHub-Token: your-token-if-set" \
  -d '{"source":"Claude","title":"Build Passed","body":"All checks green, code 482910"}'
```

---

## Environment Variables & Security

| Variable | Default | Description |
|---|---|---|
| `DESK_HUB_PORT` | `8899` | HTTP listening port |
| `DESK_HUB_WAKE_PORT` | `8898` | `wake-guard.js` listening port (lets `Desk Core` restart `:8899` remotely when the PC is awake) |
| `DESK_HUB_TOKEN` | *(auto-generated)* | Fresh installs automatically persist a 24-char random token in `data/auth-token` (`0600`, shared by `:8899` & `:8898`). Default-deny protects all `/api/*` endpoints except `/api/health`, `/api/network`, and `/api/auth/enable`, with Fail-Closed protection if the token file is unreadable. Set `DESK_HUB_TOKEN=off` only on trusted isolated networks. |
| `DESK_MEMORY_DIR` | `~/Documents/DeskMemory` | Shared local Markdown memory folder (`schedule.md`, `memo.md`, `health.md`) |
| `MI_HEALTH_PRO_URL` | `http://127.0.0.1:8000` | Optional local Mi Health Pro bridge URL (with optional `MI_HEALTH_PRO_API_KEY`) |

- **Token-embedded QR pairing**: When `DESK_HUB_TOKEN` is configured, QR codes rendered in the terminal, on `http://127.0.0.1:8899/qr` (localhost), or inside Settings on an already-authenticated device embed `#token=...` into the QR payload. Scanning automatically stores the token in `localStorage` and immediately strips it from the URL via `history.replaceState`. Unauthenticated LAN requests never receive embedded tokens.
- **Network allowlist**: Only `localhost`, RFC1918 private networks, and Tailscale `100.64.0.0/10` are permitted. Do not expose directly to the public internet.

---

## Project Structure

```text
desk-hub/
├── server.js               # Zero-dependency Node.js backend (telemetry, SSE, alerts, widgets, QR)
├── wake-guard.js           # Lightweight wake guard (:8898) for remote service restart from Desk Core
├── host-agent.ps1          # Persistent Windows SMTC & Win32 RPC daemon
├── qr.js                   # Zero-dependency QR Code encoder (synced from desk-core)
├── *.bat                   # 6 thin Windows entrypoints (internal .ps1/.vbs live in scripts/win/)
├── scripts/                # doctor.js CLI, verify-shared-ui.js, and scripts/win/ helpers
├── shared-ui.manifest.json # SHA-256 lockfile for 10 shared modules (source of truth: desk-core)
├── src/                    # Shared security/doctor/schema/weather/widgets + OS/health adapters
├── public/                 # Zero-build frontend (standalone ?demo=1; synced from desk-core)
├── test/                   # Built-in node:test unit & live dual-server E2E tests
├── .github/workflows/      # Node 20/22 CI & GitHub Pages Live Demo workflows
└── data/                   # (gitignored) Local runtime data, persisted auth-token & config.json
```

## License

[MIT](./LICENSE)
