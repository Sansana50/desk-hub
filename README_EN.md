<div align="center">

# 🖥️ Desk Hub

**Zero-dependency cross-platform desk dashboard, wireless compute dock, mini Stream Deck & unified notification center**  
Built for old tablets, OLED phones & secondary displays — Proportional Scaling · Benchmarked Low-Heat · `<5ms` Persistent Agent · QR Connect

[![Version](https://img.shields.io/badge/version-4.2.0-38bdf8?style=flat-square)](./CHANGELOG.md)
[![Desk Hub CI](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-34d399?style=flat-square)](#project-structure)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18.0.0-818cf8?style=flat-square)](#quick-start)
[![Platform](https://img.shields.io/badge/host-Windows%20%7C%20macOS%20%7C%20Linux-60a5fa?style=flat-square)](#quick-start)
[![License: MIT](https://img.shields.io/badge/license-MIT-f5b942?style=flat-square)](./LICENSE)

### [🚀 Try Interactive Live Demo (No Install Required)](https://sansana50.github.io/desk-hub/?demo=1)

[简体中文](./README.md) · **English** · [Changelog](./CHANGELOG.md)

</div>

---

## 📸 Screenshots (v4.0 Borderless StandBy Edition)

| StandBy Minimalist Clock (16:10 Tablet) | 🎵 Full-Viewport Vinyl Immersive Stage |
| :---: | :---: |
| ![Main Clock Dashboard](./docs/screenshots/main-clock.png) | ![Immersive Music Stage](./docs/screenshots/immersive-music.png) |

| 🕰 3D Mechanical Split-Flap Clock | ⌚ Braun / StandBy Minimal Analog Split |
| :---: | :---: |
| ![3D Mechanical Flip Clock](./docs/screenshots/face-flip.png) | ![Minimal Analog Split](./docs/screenshots/face-analog.png) |

| Unified Notification Drawer (Highlight Card + 1-Tap OTP) | ⚙️ Settings Center (Faces, Themes, Macros & QR) |
| :---: | :---: |
| ![Notification Drawer](./docs/screenshots/notifications-drawer.png) | ![Settings Center](./docs/screenshots/settings-center.png) |

<details>
<summary>🎨 <b>Click to view OLED True Black / Warm Amber Flip Theme & Portrait Mobile Layout</b></summary>
<br/>

| 🖤 OLED True Black (`#000` power-saving) | 🌅 Warm Amber Mechanical Flip |
| :---: | :---: |
| ![OLED True Black](./docs/screenshots/theme-oled.png) | ![Warm Amber](./docs/screenshots/theme-amber.png) |

<p align="center">
  <img src="./docs/screenshots/portrait-mobile.png" alt="Portrait Proportional Layout" width="320" />
</p>
</details>

---

## 📊 Real-Device Low-Heat Benchmark (Snapdragon 660 · Xiaomi Mi Pad 4)

Unlike heavy web dashboards using full-screen `backdrop-filter` and continuous 60fps canvas animations that overheat old tablets, Desk Hub was empirically profiled on a 2018 Snapdragon 660 / Adreno 512 tablet with **zero `backdrop-filter` and zero CSS `filter: blur()`** (album ambient washes are baked once per track change on a `24×24` offscreen `<canvas>`, and all progress bars run purely on the GPU compositor via `transform: scaleX()`):

| Mode (Mi Pad 4 · 1920×1200 Always-On) | WebView + Compositor CPU | Actual FPS | Battery Temp | Notes |
|---|---:|---:|---:|---|
| Before optimization (blurs + off-screen animations) | `169.8%` – `232.8%` | `17.3` – `27.1 FPS` | `43.0°C` | GPU pipeline saturated |
| **Optimized (Default with Seconds)** | **`22.0%`** (**-87%**) | **`1.5 FPS`** | **`40.0°C`** | Cool, snappy always-on idle |
| **Hide Seconds Mode (1 DOM paint/min)** | **Ultra-low** | **`~0.02 FPS`** | **Even cooler** | Ideal for 24/7 desk clock |

---

## ✨ Highlights

- **📐 True Proportional Scaling**: Root `rem` scaling (`960×600` landscape / `430×760` portrait baseline) adapts cleanly to any resolution and aspect ratio (7"–12" tablets, 4:3 iPads, 1080p/4K monitors, portrait phones) with crisp vector typography and per-device scale fine-tuning (`85%–122%`).
- **🎨 Borderless Apple StandBy Aesthetics + 3 Clock Faces + 5 Zero-Overhead Themes**: Frameless floating obsidian canvas with **StandBy Minimal (bold/light editorial digits)**, **3D Mechanical Split-Flap**, and **Braun-inspired Analog Split** clock faces (tap clock or press `C` to cycle; `?face=flip` / `?face=analog` supported), paired with **Deep Ocean**, **OLED True Black (`#000`)**, **Warm Amber**, **Aurora Green**, and **Cyber Violet** CSS-variable themes. Includes **12/24-hour toggle**, **Hide Seconds ultra-low-power mode**, and optional **Chinese Lunar Calendar**.
- **⚡ Custom Quick Macros + 📊 Live JSON Data Widgets**: Configure up to 6 Stream Deck buttons (Home Assistant webhooks, Windows shortcuts, safe PC URLs/apps, tablet links) and up to 4 **Custom JSON Widgets** fetched & cached server-side with dot-path extraction (`stargazers_count`, `data.items[0].temp`) — zero browser CORS issues.
- **🎵 `<5ms` Persistent Host Agent + SSE Push + Cross-Platform**: On Windows, a single resident `host-agent.ps1` handles SMTC artwork and pre-compiled Win32 media/volume/clipboard RPC in `<5ms` paired with `GET /api/stream` SSE push; also runs natively on **macOS** and **Linux** hosts.
- **🔔 Unified Notification Center + 1-Tap OTP Copy**: Reads Windows Toast notifications (Node `>= 22.5` built-in `node:sqlite`, graceful fallback on Node 18/20) + `/api/notify` webhook endpoint for SmsForwarder, MacroDroid, and AI agents.
- **🧠 Smart Auto-Detection, Network I/O & Offline QR Connect**: Auto-discovers LAN & Tailscale URLs with a **zero-dependency terminal QR code** + `/qr` page + native **Windows System Tray (`tray.bat`)**; auto-scans all drives, supports NVIDIA + AMD/Intel fallback + real-time upload/download throughput (`netstat -e`), auto-hides uninstalled optional modules, and gracefully dims when host sleeps.
- **👆 Native Touch Gestures, Keyboard Shortcuts & Bilingual UI**: Swipe left from right edge to open drawer, swipe right to close, swipe up to dismiss top banner, swipe left/right on Immersive Stage to skip tracks; `Space` / `M` / `N` / `S` / `F` / `Esc` shortcuts; auto-detected **English / 简体中文**.

---

## 🚀 Quick Start

1. **Clone & Launch**
   ```powershell
   git clone https://github.com/Sansana50/desk-hub.git
   cd desk-hub
   npm start
   ```
   *(Or double-click **`tray.bat`** to run silently with a Windows System Tray icon, or **`start.bat`** to see your LAN URLs & terminal QR code.)*

2. **Allow Windows Firewall**: Double-click **`allow-firewall.bat`** (or run `npm run firewall`) to allow private LAN & Tailscale subnets on TCP port `8899`.

3. **Pair Your Tablet**: Scan the QR code in the terminal or at `http://127.0.0.1:8899/qr`, tap `⛶` for fullscreen (or **Add to Home Screen** as a PWA).

---

## 🔔 Webhook Push API (`/api/notify`)

Supports `POST JSON`, `POST application/x-www-form-urlencoded`, and `GET` query params (`source`/`app`/`from`, `title`/`subject`, `body`/`content`/`message`/`msg`/`text`).

```bash
curl -X POST http://127.0.0.1:8899/api/notify \
  -H "Content-Type: application/json" \
  -H "X-DeskHub-Token: your-token-if-set" \
  -d '{"source":"Claude","title":"Build Passed","body":"All checks green, code 482910"}'
```

---

## 🔐 Environment Variables & Security

| Variable | Default | Description |
|---|---|---|
| `DESK_HUB_PORT` | `8899` | HTTP listening port |
| `DESK_HUB_TOKEN` | *(empty)* | Optional token protecting all write endpoints, custom macros, clipboard APIs, and `/api/notify` (`X-DeskHub-Token` header). **Recommended on shared Wi-Fi.** |

Built-in IP allowlist permits only `localhost`, RFC1918 private LANs, and Tailscale `100.64.0.0/10`. Custom actions execute only saved allowlisted entries without shell interpolation.

---

## 📁 Project Structure

```text
desk-hub/
├── server.js               # Zero-dependency Node.js backend (telemetry, SSE, alerts, widgets, QR)
├── host-agent.ps1          # Persistent Windows SMTC & <5ms Win32 RPC daemon
├── qr.js                   # Zero-dependency ISO/IEC 18004 QR Code encoder (terminal + SVG)
├── tray.ps1 / tray.bat     # Native Windows System Tray resident app
├── src/                    # Modular security, schema, OTP, proxy-safe weather, widgets & OS adapters
├── public/                 # Zero-build frontend (supports GitHub Pages & standalone ?demo=1)
├── test/                   # Built-in node:test unit & live HTTP integration test suite
├── .github/workflows/      # Node 20/22 CI & GitHub Pages Live Demo workflows
└── data/                   # (gitignored) Local runtime data & config.json
```

## License

[MIT](./LICENSE)
