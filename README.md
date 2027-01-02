<div align="center">

# Desk Hub

**[Desk Core](https://github.com/Sansana50/desk-core) 的轻量 PC 端代理（亦可单独作为零依赖极简桌面副屏使用）**  
面向闲置旧平板与桌面副屏 · 硬件/媒体/通知桥接 · 骁龙 660 实测低温优化 · 扫码直连

[![Version](https://img.shields.io/badge/version-4.2.0-38bdf8?style=flat-square)](./CHANGELOG.md)
[![Desk Hub CI](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-34d399?style=flat-square)](#项目结构)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-818cf8?style=flat-square)](#快速开始)
[![Platform](https://img.shields.io/badge/host-Windows%20%7C%20macOS%20%7C%20Linux-60a5fa?style=flat-square)](#快速开始)
[![License: MIT](https://img.shields.io/badge/license-MIT-f5b942?style=flat-square)](./LICENSE)

### [免安装在线交互预览 (Live Demo)](https://sansana50.github.io/desk-hub/?demo=1)

**简体中文** · [English](./README_EN.md) · [更新日志](./CHANGELOG.md)

</div>

---

## 项目定位与边界

- **主要职责**：作为 **[Desk Core](https://github.com/Sansana50/desk-core)** 运行在主力电脑上的轻量代理，提供硬件遥测、媒体封面与播放控制（SMTC）、Windows 系统通知/验证码同步、剪贴板读写与白名单应用启动。
- **独立使用**：如果你只需要一个零依赖、浏览器直开的极简中文时钟/听歌/通知副屏，也可以单独运行 `Desk Hub`，无需安装其他组件。
- **定位说明与项目区分**：
  - `Desk Hub` 已冻结大型功能扩张，专注稳定、低占用与老设备护屏，**不追求做成大而全的组件平台**。如果你需要上百个桌面组件、跨平台原生客户端或 AI Coding 额度/审批面板，建议直接使用更成熟的开源项目（如 `ersinkoc/phonebox` 或 `SuchByte/Macro-Deck`）。
  - 如果你希望旧平板在**电脑关机后依然 24 小时独立运行**并具备端侧离线语音唤醒与定时提醒，请使用主项目 **[Desk Core](https://github.com/Sansana50/desk-core)**。
  - 本仓库为纯软件 Node.js + Web 方案，与面向 ESP32-S3 屏幕硬件的同名仓库 `zacharyinserra/deskhub` 无关。

---

## 界面预览（实机截图）

| StandBy 极简大数字（16:10 平板） | 全视口黑胶听歌舞台（零 CSS blur 氛围底色） |
| :---: | :---: |
| ![主屏极简大时钟](./docs/screenshots/main-clock.png) | ![听歌沉浸大封面](./docs/screenshots/immersive-music.png) |

| 3D 机械翻页时钟 | 极简指针双栏表盘 |
| :---: | :---: |
| ![3D 机械翻页时钟](./docs/screenshots/face-flip.png) | ![极简指针双栏表盘](./docs/screenshots/face-analog.png) |

| 二级通知抽屉（高亮卡 + 验证码一键复制） | 设置中心（表盘 / 主题 / 快捷宏 / 扫码） |
| :---: | :---: |
| ![统一通知抽屉](./docs/screenshots/notifications-drawer.png) | ![设置中心](./docs/screenshots/settings-center.png) |

<details>
<summary><b>查看更多主题（OLED 纯黑 / 暖琥珀翻页）与手机竖屏布局</b></summary>
<br/>

| OLED 纯黑主题（真 `#000`） | 暖琥珀主题（3D 机械翻页） |
| :---: | :---: |
| ![OLED 纯黑主题](./docs/screenshots/theme-oled.png) | ![暖琥珀主题](./docs/screenshots/theme-amber.png) |

<p align="center">
  <img src="./docs/screenshots/portrait-mobile.png" alt="竖屏等比例自适应" width="320" />
</p>
</details>

> **本地免后端预览**：克隆后直接用浏览器打开 [`public/index.html`](./public/index.html)（或启动后访问 `/?demo=1`）即可体验交互界面。

---

## 老旧平板实测数据（骁龙 660 · 小米平板 4）

为避免旧平板长时间常亮发烫，前端不使用 `backdrop-filter` 和 CSS `filter: blur()`（专辑氛围底色在切歌时一次性通过 `24×24` 离屏 `<canvas>` 生成），进度条统一使用 `transform: scaleX()` 更新，抽屉关闭时挂起隐藏动效。在小米平板 4（骁龙 660 / Adreno 512，1920×1200，Via 浏览器全屏）上的对比实测如下：

| 运行状态 | WebView + 合成器总 CPU | 实测刷新率 | 机身电池温度 | 说明 |
|---|---:|---:|---:|---|
| 优化前（全屏模糊 + 隐藏层空跑动效） | `169.8%` ~ `232.8%` | `17.3` ~ `27.1 FPS` | `43.0°C` | GPU 管线饱和、发热明显 |
| **优化后（默认显示秒数）** | **`22.0%`** (**-87%**) | **`1.5 FPS`** | **`40.0°C`** | 稳态流畅 |
| **开启「隐藏秒数」（每分钟刷新 1 次）** | **极低待机** | **`~0.02 FPS`** | **更低** | 适合 24 小时常亮摆件 |

---

## 核心功能

- **PC 代理与实时遥测**：采集主机 CPU、内存、全盘符、NVIDIA/集显与网络吞吐；Windows 端通过常驻 `host-agent.ps1` 管道处理 Win32 媒体键/音量/剪贴板与 SMTC 封面，替代逐次冷启动 PowerShell 子进程；同步兼容 macOS 与 Linux 基础遥测。
- **无边框表盘与等比例缩放**：基于根字号 `rem` 适配不同分辨率与纵横比（支持 `85%–122%` 缩放微调）；内置极简大字、3D 翻页、指针双栏 3 套表盘（轻点时钟或按 `C` 切换）与 5 套 CSS 变量主题（含 `#000` OLED 纯黑）。
- **统一通知中心与验证码提取**：自动读取 Windows 系统通知库（需 Node `>= 22.5` 内置 `node:sqlite`，低版本自动降级）并开放 `/api/notify` 供手机转发器或 AI 工具推送；支持自动识别 4–8 位验证码并一键写入剪贴板。
- **轻量快捷宏与 JSON 数据小组件**：支持配置最多 6 个控台宏（Webhook、白名单主机应用/网页、平板链接）与 4 个服务端缓存拉取的 JSON 指标小组件。
- **可选扩展开关**：在「设置 → 拓展」中可按需启停 `DeskMemory` 共享 Markdown 同步与本地 `Mi Health Pro` 健康桥接，默认保持轻量。
- **离线二维码直连与系统托盘**：零依赖终端 ASCII 二维码 + `/qr` 扫码页 + Windows 托盘程序（`tray.bat`）；配置口令后，本机二维码自动内嵌配对口令，扫码即可完成鉴权。

---

## 快速开始

### 1. 克隆并启动

```powershell
git clone https://github.com/Sansana50/desk-hub.git
cd desk-hub
npm start
```

> **Windows 免命令行方式**：
> - 双击 **`tray.bat`**（推荐）：后台运行并驻留右下角系统托盘，双击打开扫码页，右键可重启/放行防火墙/管理开机自启；
> - 双击 **`start.bat`**：在前台终端打印局域网 / Tailscale 地址与终端二维码。

### 2. 放行 Windows 防火墙（局域网 / Tailscale 访问必需）

双击 **`allow-firewall.bat`**（或执行 `npm run firewall`），仅放行私网（`LocalSubnet` 与 Tailscale `100.64.0.0/10`）访问 TCP `8899`（主服务）与 `8898`（唤醒守卫）。

### 3. 扫码打开

平板扫描终端或本机 `http://127.0.0.1:8899/qr` 中的二维码，点右上角 `⛶` 全屏（或「添加到主屏幕」）。

| 根目录入口脚本 | 作用（内部 `.ps1`/`.vbs` 已统一收拢于 `scripts/win/`） |
|---|---|
| `tray.bat` | 启动主服务与唤醒守卫并驻留 Windows 系统托盘 |
| `start.bat` | 前台终端启动并打印终端二维码 |
| `allow-firewall.bat` | 放行 Windows 防火墙私网入站（TCP `8899` 与唤醒守卫 `8898`） |
| `install-startup.bat` / `uninstall-startup.bat` | 安装 / 卸载 Windows 开机自启（含 `DeskHub.lnk` 与 `DeskHubWakeGuard.lnk`） |
| `stop-desk-hub.bat` | 停止主服务（默认保留 `:8898` 唤醒守卫以便平板远程拉起；附加 `-IncludeGuard` 一并停止） |
| `npm run wake-guard` / `npm run doctor` | 手动前台运行唤醒守卫 (`:8898`) / 运行一键体检诊断 CLI |

---

## 触控手势与键盘快捷键

| 操作方式 | 触发动作 |
|---|---|
| **右边缘向左滑 / 抽屉内向右滑** | 打开 / 关闭通知与控台抽屉 |
| **顶部通知横幅上滑** | 关闭横幅 |
| **沉浸听歌舞台左右滑 / 下滑** | 切换上一曲·下一曲 / 退出纯沉浸播放器（`Esc` / `M` / 右上角微光退出键均可返回） |
| **`Space` / `M` / `N` / `S` / `F` / `C` / `Esc`** | 播放暂停 / 沉浸音乐 / 夜间模式 / 屏保 / 全屏 / 切换表盘 / 关闭浮层 |

---

## Webhook 推送（`/api/notify`）

支持 `POST JSON`、`POST x-www-form-urlencoded` 与 `GET` 查询参数：

| 语义 | 字段名（任选其一） | 说明 |
|---|---|---|
| 来源 | `source` / `app` / `from` | 命中设置中的高亮关键词时触发高亮卡片 |
| 标题 | `title` / `subject` | 通知标题 |
| 正文 | `body` / `content` / `message` / `msg` / `text` | 含验证码语义与 4–8 位数字时生成一键复制按钮 |

```bash
curl -X POST http://127.0.0.1:8899/api/notify \
  -H "Content-Type: application/json" \
  -H "X-DeskHub-Token: your-token-if-set" \
  -d '{"source":"Claude","title":"任务已完成","body":"构建全部通过，验证码 482910"}'
```

---

## 环境变量与安全建议

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `DESK_HUB_PORT` | `8899` | Desk Hub HTTP 监听端口 |
| `DESK_HUB_WAKE_PORT` | `8898` | `wake-guard.js` 唤醒守卫监听端口（`doctor` 同时向后兼容 `WAKE_GUARD_PORT`） |
| `DESK_HUB_TOKEN` | *(自动持久化)* | 全新安装默认自动生成 24 位随机口令写入 `data/auth-token`（`0600`，`:8899` 与 `:8898` 共用），可设环境变量覆盖或填 `off` 关闭。除 `/api/health`、`/api/network` 与 `/api/auth/enable` 外，**默认拒绝保护全部 `/api/*` 读写接口**；口令文件异常时自动 Fail-Closed。 |
| `DESK_MEMORY_DIR` | `~/Documents/DeskMemory` | 共享生活记忆目录（`schedule.md`、`memo.md`、`health.md` 等） |
| `MI_HEALTH_PRO_URL` | `http://127.0.0.1:8000` | 可选本机 Mi Health Pro 健康桥接地址（可选配套 `MI_HEALTH_PRO_API_KEY`） |

- **扫码自动配对**：设置 `DESK_HUB_TOKEN` 后，终端二维码与本机访问 `http://127.0.0.1:8899/qr`（或已认证设备的设置页）生成的二维码会自动以 URL Fragment（`#token=...`）内嵌口令；平板扫码打开后会自动保存至本地并立刻清除地址栏中的口令。未认证的外部局域网设备无法从 `/qr` 或 `/api/network` 获取含口令的二维码。
- **网络边界**：服务端仅放行本机回环、RFC1918 私网与 Tailscale `100.64.0.0/10`，请勿直接端口映射到公网。

---

## 常见问题 (FAQ)

<details>
<summary><b>1. 为什么歌名和专辑封面没有显示？</b></summary>

网易云、QQ 音乐、酷狗、PotPlayer 等播放器需在软件设置中开启「Windows 系统媒体传输控制（SMTC）」，并确保服务运行在当前登录桌面会话中。
</details>

<details>
<summary><b>2. 为什么 Windows 系统通知没有同步？</b></summary>

需 Node `>= 22.5.0`（使用内置 `node:sqlite` 读取系统通知库；低版本自动跳过但不影响 `/api/notify`），并确认系统专注助手未屏蔽通知。
</details>

<details>
<summary><b>3. 平板扫码打不开页面？</b></summary>

依次检查：已运行 `allow-firewall.bat` 放行 8899 端口；Windows 当前网络设为「专用网络」；校园网若存在 AP 隔离，请使用 Tailscale IP。
</details>

<details>
<summary><b>4. 如何覆盖本地私有样式且不污染 Git？</b></summary>

在 `public/local-theme.css`（已加入 `.gitignore`）中编写自定义样式即可自动加载覆盖 `public/highlight-card.css`。
</details>

---

## 项目结构

```text
desk-hub/
├── server.js               # 零依赖 Node.js 主服务（遥测/SSE/通知/天气/小组件/扫码页）
├── wake-guard.js           # 独立轻量唤醒守卫 (:8898，供 Desk Core 隔空拉起主服务)
├── host-agent.ps1          # Windows 常驻守护管道（SMTC 封面与媒体/剪贴板 RPC）
├── qr.js                   # 零依赖 QR Code 编码器（与 desk-core 单源同步）
├── *.bat                   # 根目录 6 个 Windows 一键入口（tray/start/stop/firewall/startup）
├── scripts/                # doctor.js 诊断、verify-shared-ui.js 校验、scripts/win/ 内部运维脚本
├── shared-ui.manifest.json # 15 个共享模块的 SHA-256 真相源清单（由 desk-core 同步，含 outbound-fetch）
├── src/                    # 安全/诊断/Schema/OTP/天气/小组件（共享）+ 平台与健康桥接（独有）
├── public/                 # 零构建前端（冻结扩展，共享文件由 desk-core 单向同步）
├── test/                   # Node 原生 node:test 单元与真实双服端到端测试
├── .github/workflows/      # Node 20/22 CI 与 GitHub Pages 在线预览工作流
└── data/                   # (gitignored) 本机运行时配置、持久化口令与缓存
```

## License

[MIT](./LICENSE)
