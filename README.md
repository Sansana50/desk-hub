<div align="center">

# 🖥️ 桌面整合中心 · Desk Hub

**零依赖（Zero npm dependencies）的跨平台桌面副屏中控台、无线算力坞底座、轻量 Stream Deck 与统一通知中心**  
专为闲置旧平板、OLED 旧手机与桌面副屏深度打磨 —— 等比例缩放 · 实测低温护屏 · `<5ms` 常驻管道 · 扫码即连

[![Version](https://img.shields.io/badge/version-4.0.1-38bdf8?style=flat-square)](./CHANGELOG.md)
[![Desk Hub CI](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/Sansana50/desk-hub/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-34d399?style=flat-square)](#项目结构)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18.0.0-818cf8?style=flat-square)](#快速开始)
[![Platform](https://img.shields.io/badge/host-Windows%20%7C%20macOS%20%7C%20Linux-60a5fa?style=flat-square)](#快速开始)
[![License: MIT](https://img.shields.io/badge/license-MIT-f5b942?style=flat-square)](./LICENSE)

### [🚀 免安装在线交互体验 (Live Demo)](https://sansana50.github.io/desk-hub/?demo=1)

**简体中文** · [English](./README_EN.md) · [更新日志](./CHANGELOG.md)

</div>

---

## 📸 界面预览（脱敏实机展示 · v4.0 无边界 StandBy 硬件风）

| StandBy 极简大数字（无框黑曜石 · 16:10） | 🎵 全视口黑胶听歌沉浸舞台（零 blur 氛围光） |
| :---: | :---: |
| ![主屏极简大时钟](./docs/screenshots/main-clock.png) | ![听歌沉浸大封面](./docs/screenshots/immersive-music.png) |

| 🕰 3D 机械翻页时钟（Split-Flap） | ⌚ Braun / StandBy 极简指针双栏表盘 |
| :---: | :---: |
| ![3D 机械翻页时钟](./docs/screenshots/face-flip.png) | ![极简指针双栏表盘](./docs/screenshots/face-analog.png) |

| 二级通知抽屉（流光高亮卡 + 验证码一键复制） | ⚙️ 可视化设置中心（表盘 / 主题 / 快捷宏 / 扫码） |
| :---: | :---: |
| ![统一通知抽屉](./docs/screenshots/notifications-drawer.png) | ![设置中心](./docs/screenshots/settings-center.png) |

<details>
<summary>🎨 <b>点击查看更多主题（OLED 纯黑 / 暖琥珀翻页）与手机竖屏等比例效果</b></summary>
<br/>

| 🖤 OLED 纯黑主题（真 `#000` 省电防烧屏） | 🌅 暖琥珀主题（3D 机械翻页桌搭风） |
| :---: | :---: |
| ![OLED 纯黑主题](./docs/screenshots/theme-oled.png) | ![暖琥珀主题](./docs/screenshots/theme-amber.png) |

<p align="center">
  <img src="./docs/screenshots/portrait-mobile.png" alt="竖屏等比例自适应" width="320" />
</p>
</details>

> 💡 **本地免运行预览**：除 GitHub Pages 在线 Demo 外，克隆后直接用浏览器打开 [`public/index.html`](./public/index.html)（或启动服务后访问 `/?demo=1`）即可体验完整交互。

---

## 📊 真实老旧平板低温实测数据（骁龙 660 · 小米平板 4）

不同于市面上堆满全屏高斯模糊和 60fps 粒子动画、导致旧平板发烫掉帧的网页时钟，Desk Hub 在 2018 年骁龙 660（Adreno 512）真机上进行了多轮实测打磨：全站 **零 `backdrop-filter`、零 CSS `filter: blur()`**（专辑氛围底色由切歌时一次性烘焙的 `24×24` 离屏微缩纹理驱动），所有进度条均采用纯 GPU 合成器 `transform: scaleX()` 更新（零每秒 Layout/Paint），并在抽屉和横幅关闭时彻底挂起隐藏动效：

| 运行状态（小米平板 4 · 1920×1200 常亮） | WebView + 合成器总 CPU | 实际刷新帧率 | 机身电池温度 | 说明 |
|---|---:|---:|---:|---|
| 优化前（全屏模糊 + 隐藏抽屉空跑动效） | `169.8%` ~ `232.8%` | `17.3` ~ `27.1 FPS` | `43.0°C` | 管线饱和、发热明显 |
| **优化后（默认显示秒数）** | **`22.0%`** (**-87%**) | **`1.5 FPS`** | **`40.0°C`** | 稳态清凉流畅，零卡顿 |
| **开启「隐藏秒数」（每分钟仅刷 1 次）** | **极低待机** | **`~0.02 FPS`** | **更低** | 适合 24 小时常亮摆件 |

---

## ✨ 核心特性

- **📐 全画面等比例缩放（任意分辨率与纵横比）**
  - 全量基于根字号 `rem` 等比例缩放（横屏 `960×600` / 竖屏 `430×760` 基准），无论是 7 寸旧平板、8 寸 16:10、4:3 iPad、1080p/4K 显示器还是竖屏手机，无黑边等比铺满且矢量清晰；设置内支持按观看距离微调倍率（`85%–122%`）。
- **🎨 无边界 Apple StandBy 硬件美学 + 3 套时钟表盘 + 5 套零功耗色板**
  - 拆掉顶栏与中央时钟的厚重旧框，内置 **极简大字（粗细反差排版）/ 3D 机械翻页时钟 / 极简模拟指针双栏** 三套表盘（轻点主时钟或按 `C` 键一键切换，支持 `?face=flip` / `?face=analog` 直达），搭配 **深海蓝 / OLED 纯黑 / 暖琥珀 / 极光绿 / 赛博紫** 5 套零功耗纯变量色板；支持 **12/24 小时制**、**隐藏秒数极低刷**、**原生零依赖农历**。
- **⚡ 自定义快捷宏（轻量版免费 Stream Deck）+ 📊 自定义 JSON 数据小组件**
  - 在设置中自由配置最多 6 个控台按钮（Home Assistant 智能灯 Webhook、截图/声音设置/计算器/任务管理器、安全启动主机软件/网页与平板链接），以及最多 4 个 **实时 JSON 数据小组件**（服务端防跨域缓存拉取任意 HTTP JSON 接口并按点路径提取指标，如 GitHub Stars、NAS 状态、传感器数值）。
- **🎵 `<5ms` 常驻守护管道 + SSE 实时总线 + 跨平台兼容**
  - Windows 下通过单进程常驻 `host-agent.ps1` 预编译原生 Win32 指令与监听 SMTC 专辑封面，音量调节/切歌响应 `<5ms` 零子进程毛刺，配合 `/api/stream` SSE 秒级推送；同时原生兼容 **macOS** 与 **Linux** 主机作为副屏或 [Desk Core](https://github.com/Sansana50/desk-core) 无线算力坞底座。
- **🔔 三合一统一通知中心与验证码一键复制**
  - 自动读取 Windows 系统通知库（需 Node `>= 22.5` 内置 `node:sqlite`，低版本自动降级），暴露 `/api/notify` 供手机转发器或 AI 助手推送；自动提取 4–8 位验证码一键写入电脑剪贴板。
- **🧠 智能环境感知 + 实时网速 + 离线扫码直连**
  - 启动自动打印局域网 / Tailscale URL 与**零依赖终端 ASCII 二维码**，内置 `/qr` 扫码页与 Windows 原生托盘图标（`tray.bat`）。
  - 自动扫描全盘符、支持 NVIDIA 独显与 AMD/Intel 显卡降级、实时采集主机网络上传/下载速率（无显卡主机自动复用首页第 2 格展示网速）；未安装的 Tailscale / Spacedesk / Sunshine 默认自动隐藏；主机休眠离线时自动柔暗并显示重连提示。
- **👆 原生平板触控手势 + 桌面键盘快捷键 + 中英双语**
  - 屏幕右侧边缘左滑拉出通知抽屉、抽屉右滑关闭、顶部横幅上滑秒关、沉浸听歌左右滑切歌；内置简体中文 / English 自动检测与一键切换。

---

## 🚀 快速开始（3 步点亮旧平板）

### 1. 克隆并启动服务

```powershell
git clone https://github.com/Sansana50/desk-hub.git
cd desk-hub
npm start
```

> **Windows 零命令行用法**：
> - 直接双击 **`tray.bat`**（推荐）：后台启动服务并在右下角常驻**系统托盘图标**，双击托盘直接弹扫码页，右键可重启/放行防火墙/开关开机自启/退出；
> - 或双击 **`start.bat`**：在前台终端显示局域网 / Tailscale 地址与扫码二维码。

### 2. 放行 Windows 防火墙（局域网 / Tailscale 访问必需）

双击 **`allow-firewall.bat`**（或在托盘菜单点「放行防火墙」/ 终端执行 `npm run firewall`），自动放行私网（`LocalSubnet` 与 Tailscale `100.64.0.0/10`）访问端口 `8899`。

### 3. 扫码打开 & 常用脚本一览

平板扫描终端或 `http://127.0.0.1:8899/qr` 上的二维码，点右上角 `⛶` 全屏（或「添加到主屏幕」以 PWA 无边框运行）。

| 脚本 | 作用 |
|---|---|
| `tray.bat` / `start-tray.vbs` | **推荐**：启动服务并驻留 Windows 右下角系统托盘 |
| `start.bat` | 前台终端启动，打印本机局域网 IP 与终端二维码 |
| `allow-firewall.bat` | 一键放行 Windows 防火墙私网入站（TCP 8899） |
| `install-startup.bat` / `uninstall-startup.bat` | 安装 / 卸载 Windows 开机静默自启快捷方式 |
| `restart-desk-hub.vbs` / `stop-desk-hub.bat` | 静默重启或一键停止后台服务与 SMTC 监听进程 |

---

## 👆 触控手势与键盘快捷键

| 操作方式 | 触发动作 |
|---|---|
| **从屏幕右边缘向左滑** | 直接拉出通知 / 控台二级抽屉 |
| **抽屉内向右滑** | 收回抽屉 |
| **顶部通知横幅上滑** | 立即关闭横幅 |
| **沉浸听歌舞台左右滑** | 切换下一曲 / 上一曲 |
| **`Space` / `M` / `N` / `S` / `F` / `Esc`** | 播放暂停 / 沉浸音乐 / 夜间模式 / 屏保 / 全屏 / 关闭浮层 |

---

## 🔔 Webhook 推送与手机通知转发配置

服务端暴露 `/api/notify` 接口，支持 **`POST JSON`**、**`POST x-www-form-urlencoded`** 与 **`GET` 查询参数**。

| 语义 | 支持的字段名（任选其一） | 说明 |
|---|---|---|
| 来源标签 | `source` / `app` / `from` | 包含设置中的高亮关键词（如 `Claude`/`AI`）将触发流光卡片 |
| 标题 | `title` / `subject` | 通知主标题 |
| 正文 | `body` / `content` / `message` / `msg` / `text` | 含验证码上下文 + 4–8 位数字自动生成一键复制按钮 |

**SmsForwarder（安卓短信 / 微信 / 应用转发）模板**：
- URL：`http://<主机局域网或Tailscale_IP>:8899/api/notify`（`POST`）
- Headers：`Content-Type: application/json`（如设置了口令则加 `X-DeskHub-Token: <token>`）
- Body：`{"source":"[app_name]","title":"[title]","body":"[msg]"}`

**MacroDroid / iOS 快捷指令（GET 一行推送）**：
```text
http://<主机IP>:8899/api/notify?source=Phone&title=新短信&body=您的验证码为123456&token=your-token-if-set
```

**curl 测试**：
```bash
curl -X POST http://127.0.0.1:8899/api/notify \
  -H "Content-Type: application/json" \
  -H "X-DeskHub-Token: your-token-if-set" \
  -d '{"source":"Claude","title":"任务已完成","body":"构建全部通过，验证码 482910"}'
```

---

## 🔐 环境变量与安全边界

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `DESK_HUB_PORT` | `8899` | 服务监听端口 |
| `DESK_HUB_TOKEN` | *(空)* | **在校园网 / 公司共享局域网强烈建议设置**。保护所有写操作、自定义快捷宏、剪贴板读写与 `/api/notify`（请求头 `X-DeskHub-Token` 或在设置中填入）。 |

> ⚠️ 本服务内置私网 IP 白名单（仅放行本机、RFC1918 私网与 Tailscale `100.64.0.0/10`），自定义快捷宏仅执行已保存在本机配置中的白名单条目（不使用 shell 解析）。**请勿直接映射到公网暴露**，跨网访问推荐使用 Tailscale。

---

## 🎨 本地私有皮肤覆盖（不污染 Git 仓库）

开源高亮卡片样式位于 `public/highlight-card.css`；如需定制私人专属头像/样式且不上传 GitHub，新建 `public/local-theme.css`（已 `.gitignore`）即可自动叠加覆盖。

---

## ❓ 常见问题 (FAQ)

<details>
<summary><b>1. 为什么歌名和专辑封面没有显示？</b></summary>

网易云、QQ 音乐、酷狗、PotPlayer 等播放器需先在软件设置里开启「Windows 系统媒体传输控制（SMTC）」。浏览器播放音视频会自动接入；同时请确保服务运行在当前登录桌面会话中。
</details>

<details>
<summary><b>2. 为什么 Windows 系统通知没有同步过来？</b></summary>

请执行 `node -v` 确认版本 `>= 22.5.0`（低于该版本因缺少内置 `node:sqlite` 会跳过系统通知库，但 `/api/notify` 推送照常工作），并确认 Windows 系统通知未被专注助手屏蔽。
</details>

<details>
<summary><b>3. 平板扫码或输局域网 IP 打不开？</b></summary>

1. 先运行 `allow-firewall.bat` 放行 8899 端口；
2. 检查 Windows 当前 Wi-Fi 是否被识别为「公用网络」，改为「专用网络」；
3. 校园网/访客 Wi-Fi 若开启 AP 隔离，改用 Tailscale IP 即可直连。
</details>

<details>
<summary><b>4. 为什么提示「不支持 Screen Wake Lock」？</b></summary>

浏览器安全规范仅允许 `https://` 或 `localhost` 调用 `navigator.wakeLock`。局域网 HTTP 访问建议在安卓平板「开发者选项」中开启「充电时屏幕不休眠」或使用 Via / Fully Kiosk。
</details>

<details>
<summary><b>5. 如何在自己 Fork 的仓库开启一键在线 Demo？</b></summary>

本仓库已内置 `.github/workflows/pages.yml`：只需在 GitHub 仓库进入 `Settings → Pages → Source` 选择 **GitHub Actions**，推送后即自动将 `public/` 部署为静态免后端在线演示页。
</details>

---

## 📁 项目结构

```text
desk-hub/
├── server.js               # 零依赖 Node.js 主服务（硬件/网速/SSE/通知/天气/小组件/扫码页）
├── host-agent.ps1          # Windows 单进程常驻守护管道（SMTC 封面 + <5ms 按键/息屏/剪贴板 RPC）
├── qr.js                   # 零依赖 ISO/IEC 18004 QR Code 编码器（终端字符 + 矢量 SVG）
├── tray.ps1 / tray.bat     # 原生 Windows 系统托盘常驻程序（右键一键管理）
├── src/
│   ├── security.js         # IP 白名单、常量时间 Token 校验、SSRF 防护与原子 JSON 写入
│   ├── config-schema.js    # UI 配置、快捷宏与自定义 JSON 数据小组件 Schema 规范化
│   ├── otp.js              # 安全 Toast XML 实体解码与高精度验证码提取
│   ├── weather.js          # 抗代理漂移智能定位与 Open-Meteo 气象解析
│   ├── widgets.js          # 自定义 JSON 数据卡片服务端拉取与安全点路径提取
│   └── platform.js         # Windows 常驻守护 RPC + macOS / Linux 跨平台适配层
├── public/                 # 零构建同源前端（支持独立打开与 GitHub Pages ?demo=1）
├── test/                   # Node 原生 node:test 单元与 HTTP 极端边界集成测试套件
├── .github/workflows/      # Node 20/22 自动化 CI 与 GitHub Pages 在线 Demo 部署工作流
└── data/                   # (gitignored) 本机运行时配置、通知与缓存
```

## License

[MIT](./LICENSE)
