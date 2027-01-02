# Changelog

All notable changes to **Desk Hub** are documented in this file.

## [Unreleased]

### Changed & Hardened
- **PC Companion Repositioning & Wake Guard (`wake-guard.js :8898`)**: Positioned `Desk Hub` as the lightweight Windows/macOS/Linux PC companion for 24/7 `Desk Core`, while keeping the frozen standalone UI & Live Demo synced from `desk-core` via `shared-ui.manifest.json` (`10` shared modules).
- **Default-Deny Security & Doctor CLI**: Enabled automatic 24-char persisted auth token on fresh installs, Fail-Closed protection, loopback-only token rotation with immediate SSE kick, unified out-of-band `readBodyOrReject` across all write routes, shared `src/doctor-kit.js` + `npm run doctor`, and live dual-server E2E tests.
- **Windows Script Cleanup & Fixes**: Removed obsolete `media-watcher.ps1`, consolidated internal `.ps1`/`.vbs` scripts under `scripts/win/` (keeping 6 thin `.bat` entrypoints at root), unified startup shortcuts between `install-startup.ps1` and `tray.ps1`, aligned `doctor.js` with `DESK_HUB_WAKE_PORT` / `MI_HEALTH_PRO_URL`, and fixed `POST /api/extensions` SSE `config` payload compatibility (`uiConfig`).

## [4.2.0] - 2026-12-29

### Added
- **Unified Extensions Hub (`⚙️ Settings → 🧩 Extensions`, `GET/POST /api/extensions`)**:
  - Introduced shared `DEFAULT_EXTENSIONS` & `normalizeExtensions` schema (`src/config-schema.js`) alongside true backend feature switches so optional add-ons stay cleanly isolated from the core dashboard.
  - Added the **🧩 Extensions** tab (`public/index.html`, `public/style.css`, `public/app.js`) featuring obsidian-glass module cards with pure-GPU `translateX` switches and drill-down detail views for **Xiaomi Band Health (Mi Health Pro)** (with live 4-KPI preview + manual sync) and **Muse Shared Life Memory (DeskMemory)**.
  - Disabling an extension stops its background polling and write endpoints cleanly without deleting stored data; protected by existing `DESK_HUB_TOKEN` auth and backed by new HTTP integration tests.

## [4.1.0] - 2026-12-29

### Added
- **Local Mi Health Pro Wearable Health Bridge (`src/health-bridge.js`, `GET /api/mi-health`, `POST /api/mi-health/sync`)**:
  - Automatically polls local loopback `Mi Health Pro` (`http://127.0.0.1:8000` by default, configurable via `MI_HEALTH_PRO_URL` / `MI_HEALTH_PRO_API_KEY`) for Xiaomi Band daily steps, heart rate / resting HR, sleep stages & score, SpO2, stress, 7-day trend, and archive coverage — silently degrading (`available: false`, zero errors) when not installed.
  - Atomically syncs a compact Chinese Markdown summary to `Documents\DeskMemory\health.md` whenever health metrics change (feeding desktop Muse and triggering incremental sync to tablet `Desk Core` 24/7 offline cache without opening extra LAN ports).
  - Exposes structured `miHealth` telemetry in `/api/status` and `/api/mi-health` (guarded by existing LAN IP allowlist and `DESK_HUB_TOKEN`), backed by unit tests in `test/otp-widgets-and-http.test.js`.

## [4.0.1] - 2026-12-28

### Fixed
- **Fixed Windows SMTC Now-Playing Media & Album Cover Not Showing (`host-agent.ps1`)**:
  - In Windows PowerShell 5.1 (.NET Framework 4.x), `[Console]::In` is wrapped in `SyncTextReader`, whose `ReadLineAsync()` blocks synchronously on the caller thread until `stdin` receives a line — starving the SMTC media polling loop and parent-PID watchdog completely (`media.status` remained stuck on `"Closed"`).
  - Replaced `ReadLineAsync()` with a dedicated zero-CPU background `stdin` reader thread (`ConcurrentQueue<string>` + `AutoResetEvent` inside `DeskHubNative`) that wakes the STA loop in `<1ms` on RPC commands while letting 1.5s SMTC media & album cover polling run reliably without blocking.
  - Wrapped `$mgr.GetSessions()` in `@(...)` to prevent PowerShell 5.1 WinRT `IReadOnlyList` `.Count` unrolling, added 3-attempt delayed album cover retries for players that publish metadata slightly ahead of thumbnails, and added automatic 10s SMTC manager reconnection after sleep/hibernate.
  - Upgraded `test/otp-widgets-and-http.test.js` with a static `ReadLineAsync` ban and a live Windows test asserting `__MEDIA__` updates fire spontaneously within 4 seconds while stdin is idle.

## [4.0.0] - 2026-12-28

### Major Visual Overhaul — Borderless Apple StandBy Hardware Edition
- **Frameless Atmospheric Obsidian Architecture (`style.css`)**: Stripped legacy heavy blue glossy frames and outer borders from the topbar and hero stage so timepieces float directly on an open, deep obsidian atmospheric canvas; unified pill-shaped ghost controls across the topbar and all 5 zero-overhead hardware themes (`ocean`, `oled`, `amber`, `aurora`, `cyber`).
- **3 Horological StandBy Clock Faces (`clockFace: minimal | flip | analog`, tap clock or press `C` to cycle, `?face=...` supported)**:
  - **StandBy Minimal (`minimal`)**: Monumental `11.2rem` sculptural bold-hour (`800`) + ultra-light-minute (`300`) editorial typography with smooth minute-change GPU roll-in, optical colon alignment, and floating seconds badge.
  - **3D Mechanical Split-Flap (`flip`)**: Matte-obsidian physical split-flap cards with center hinge seam, metallic side pins, compact seconds tile, and pure-GPU `perspective(600px) rotateX()` flap-drop animation on value change.
  - **Braun / StandBy Analog Split (`analog`)**: Pure-SVG 60-tick precision horological dial with sculpted luminous hands and warm-amber second hand (pure GPU `transform: rotate()`) paired side-by-side with an editorial date, lunar calendar, and weather widget (auto-stacking cleanly in portrait mode).
- **Full-Viewport Immersive Vinyl Stage (`index.html`, `style.css`, `app.js`)**:
  - Upgraded the zero-blur `24×24` offscreen `<canvas>` ambient cover engine (`1.68×` chroma / `0.86×` luminance) to bathe the **entire viewport** in lush, vibrant album colors while keeping `0 backdrop-filter` and `0 filter: blur()`.
  - Added a physical concentric-grooved black vinyl disc that glides gracefully out from behind the album sleeve with subtle GPU spin + a 4-bar GPU `scaleY` audio equalizer strictly gated to active playback in immersive mode (0 idle GPU cost in Clock / StandBy modes), paired with a bright circular hero Play/Pause button and grouped volume pill.
- **Uncluttered Floating Dock**: Streamlined bottom media dock to 3 focused transport buttons (circular hero Play/Pause + ghost Prev/Next) for dramatically wider unobstructed track titles, and redesigned the 4 hardware tiles into precision instrument capsules with top accent status LEDs, prominent `1.48rem` primary readouts, and slim GPU `scaleX` gauges.

## [3.9.0] - 2026-12-28

### Improved & Optimized (UI, Motion & GPU Thermal Craftsmanship)
- **Inline Monochrome Vector SVG Icon System (`index.html`, `style.css`, `app.js`)**: Replaced system color emojis across the topbar, media transport controls, album placeholders, drawer tabs, and modal controls with a zero-request inline `<symbol>` monochrome vector icon sprite (`stroke="currentColor"`, dual `href` + `xlink:href` for Android 8+ WebViews) — eliminating cross-OS baseline drift and dated color-emoji rendering on older tablets.
- **Topbar Visual Hierarchy Decluttering**: Stripped heavy outer borders and drop-shadows from read-only service telemetry (`副屏` / `Sunshine` / `RDP`) into a quiet LED status cluster, establishing clear visual separation from interactive control buttons.
- **Ceramic/Metallic Clock Typography Micro-Sculpting**: Added per-theme vertical luminance gradients (`--clock-grad`) over a separate zero-bleed shadow layer (`#clockHMShadow`) with optical vertical centering on the colon (`.clock-colon`), updated strictly once per minute.
- **Pure-GPU `transform: scaleX()` Progress Bars (`setBarProgress`)**: Migrated all media playback, Pomodoro, and hardware telemetry bars (`.np-prog-fill`, `.pomo-fill`, `.bar-fill`) from `style.width` mutations to memoized `transform: scaleX(0..1)` compositor updates — eliminating per-second Layout + Paint passes during music playback.
- **Zero-Blur `24×24` Offscreen `<canvas>` Ambient Cover Wash (`buildAmbientCoverWash`)**: Completely removed CSS `filter: blur(22px)` / `blur(14px)` from `.hero-music-bg` and `.np-ambient`; track artwork is now downsampled and chroma-baked once on song change into a tiny `24×24` texture upscaled via native GPU bilinear sampling (~1/50th VRAM & zero per-frame blur shader cost on Snapdragon 660 / Adreno 512).
- **Spatial Stage Cross-Zoom & Bidirectional Spring Modals**: Added smooth `opacity + scale` spatial cross-transition between the Hero Clock and Immersive Music Stage, upgraded all modals in base `style.css` to bidirectional GPU spring entry/exit transitions with `prefers-reduced-motion` support, and added automated CSS zero-blur / SVG symbol-closure regression tests (`14/14` passing).

## [3.8.0] - 2026-12-28

### Added
- **Single-Process Persistent Host Agent (`host-agent.ps1` + `src/platform.js`)**: Pre-compiles Win32 `keybd_event` / `SendMessage` once in memory and multiplexes SMTC media watching, `<5ms` volume/media/display-off actions, clipboard read/write, service detection, and fallback DirectX 3D GPU utilization over a single UTF-8 JSON-RPC pipe — eliminating dozens of cold PowerShell spawns per minute with automatic fallback.
- **Cross-Platform Compute Dock Support (Windows / macOS / Linux)**: Added native macOS (`osascript`, `pmset`, `pbcopy`/`pbpaste`, `netstat -ib`, `system_profiler`) and Linux (`playerctl`, `pactl`, `loginctl`, `wl-copy`/`xclip`, zero-spawn `/proc/net/dev`) adapters in `src/platform.js`; relaxed Node.js engine requirement to `>=18.0.0` (Node `>=22.5` automatically enables `node:sqlite` Windows Toast sync).
- **Real-Time SSE Event Bus (`GET /api/stream`)**: Pushes `media`, `notify`, and `config` events in milliseconds to connected dashboards (with `?token=` / Header authentication when `DESK_HUB_TOKEN` is enabled).
- **Custom JSON Data Widgets (`GET /api/widgets`, `customWidgets`)**: Configure up to 4 live JSON metric tiles in Settings → Display with safe dot-path extraction (`a.b[0].c`, prototype-pollution immune), SSRF protection, and server-side TTL caching (no browser CORS failures).
- **Zero-Dependency Automated Test Suite & CI (`npm test`, `.github/workflows/ci.yml`)**: Modularized backend into `src/security.js`, `src/config-schema.js`, `src/otp.js`, `src/weather.js`, `src/widgets.js`, and `src/platform.js` with Node `node:test` unit + live HTTP integration tests across Node 20 & 22.

### Fixed & Hardened
- **Eliminated First-Load Double Refresh**: Switched frontend version check from static constant comparison to runtime server-upgrade detection (`loadedServerVersion`), preventing unnecessary `location.reload()` on new tabs while preserving seamless hot-reload on backend upgrades.
- **Security & Extreme Edge-Case Hardening**:
  - Constant-time SHA-256 `crypto.timingSafeEqual` token verification + IPv6 ULA/Link-Local private subnet support;
  - Blocked remote unauthenticated injection of `type: "app"` custom macros and UNC network-share execution paths (`\\server\share`);
  - Hardened SSRF checks against cloud IMDS (`169.254.0.0/16`, Alibaba/GCP metadata) and self-recursive webhook loops;
  - Atomic JSON persistence (`writeJsonAtomicSync`), multi-chunk UTF-8 safe `Buffer.concat` body reader with graceful `413` responses, non-blocking async WPN database copying, malformed URL / sibling-prefix path traversal guards, and proxy-resilient China timezone geolocation.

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
