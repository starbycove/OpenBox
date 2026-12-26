<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="OpenBox Logo" />

  <h1>OpenBox</h1>

  <p>
    <strong>免费开源的 macOS 装机助手与软件中心：图形化安装软件、Google 多账号与 2FA、局域网加速与传文件、Dock 整理和系统调优，不用敲一行命令。</strong>
  </p>
  <p>
    <em>A free, open-source macOS app (Tauri + Rust) to install Homebrew &amp; popular Mac apps without the terminal, manage Google accounts with local 2FA, share files over Wi-Fi, tidy the Dock and toggle common system settings.</em>
  </p>

  <p>
    <a href="https://github.com/starbycove/OpenBox/releases/latest">
      <img src="https://img.shields.io/github/v/release/starbycove/OpenBox?style=flat-square&logo=github&color=2563eb" alt="Latest Release" />
    </a>
    <a href="https://github.com/starbycove/OpenBox/actions/workflows/release.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/starbycove/OpenBox/release.yml?style=flat-square&logo=githubactions&label=Release%20CI" alt="Release CI" />
    </a>
    <a href="https://github.com/starbycove/OpenBox/releases/latest">
      <img src="https://img.shields.io/badge/platform-macOS%2012%2B%20(Apple%20Silicon)-111827?style=flat-square&logo=apple" alt="Platform" />
    </a>
    <a href="https://v2.tauri.app/">
      <img src="https://img.shields.io/badge/Tauri-v2-24c8db?style=flat-square&logo=tauri&logoColor=white" alt="Tauri v2" />
    </a>
    <a href="https://www.rust-lang.org/">
      <img src="https://img.shields.io/badge/Rust-2021-f97316?style=flat-square&logo=rust&logoColor=white" alt="Rust" />
    </a>
    <a href="https://github.com/starbycove/OpenBox/blob/main/LICENSE">
      <img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square&logo=opensourceinitiative&logoColor=white" alt="License" />
    </a>
  </p>

  <p>
    <a href="#-为什么选择-openbox">设计初衷</a> ·
    <a href="#-核心功能矩阵">核心功能</a> ·
    <a href="#-下载与安装">下载安装</a> ·
    <a href="#-系统架构">系统架构</a> ·
    <a href="#-本地开发与构建">源码构建</a> ·
    <a href="#-常见问题-faq">常见问题</a> ·
    <a href="https://starbycove.github.io/OpenBox/">官方网站</a>
  </p>

  <picture>
    <source srcset="docs/screenshots/discover-dark.webp" media="(prefers-color-scheme: dark)" />
    <img src="docs/screenshots/discover-light.webp" width="880" alt="OpenBox 发现应用界面：左侧为账号管理、软件中心、局域网、工具四组导航，右侧按分类列出可一键安装的 Mac 软件" />
  </picture>
</div>

> **OpenBox 是什么？** 一款 macOS 原生桌面应用，适合刚换新 Mac、不想学 Homebrew 命令、同时用多个 Google 账号，或经常在 Mac 和手机之间传文件的人。支持 macOS 12+，提供 Apple Silicon 安装包（Intel Mac 可用 v0.0.21），免费下载：[GitHub Releases](https://github.com/starbycove/OpenBox/releases/latest)。更多截图见 [官方网站](https://starbycove.github.io/OpenBox/#tour)。

---

## 💡 为什么选择 OpenBox？

换新 Mac 或日常维护软件时，往往要在终端脚本、Homebrew 报错、海外慢速下载、跨设备传文件、多账号切换、杂乱的 Dock 栏和系统设置开关之间反复来回。**OpenBox** 将这些高频场景收敛进一个轻量原生桌面应用中（Tauri v2 + Rust）：

| 传统 Mac 装机与日常维护痛点 | OpenBox 解决方案 |
| :--- | :--- |
| **Homebrew 安装门槛高**：需手动装 Xcode CLT、配环境变量、找国内镜像源 | **一键静默引导**：自动通过 `softwareupdate` 装好 CLT，一键切换清华 / 中科大 / 阿里 / 官方源并写入 `~/.zprofile` & `~/.zshrc` |
| **开源软件下载慢**：GitHub Release 或 Cask 官方源直连较慢甚至中断 | **局域网加速**：自动发现同 Wi-Fi / 局域网可用代理节点并测速，**仅作用于应用内下载、自更新与账号拉取，不改系统全局网络** |
| **Mac 与手机/平板互传麻烦**：装第三方传文件工具或开云盘太重 | **局域网服务（零依赖文件共享）**：选任意目录一键起服并生成离线二维码，同 Wi-Fi 浏览器扫码即可浏览相册、在线预览音视频/PDF、流式下载、双向文字快传与可选上传 |
| **软件来源分散**：有的在 Brew，有的在 GitHub Releases，有的在 Steam | **新机启航 + 四大发现源**：内置 21 款「新机启航」装机清单、126 款精选应用（银河系 42 + 河外星系 84，10 大统一分类）、Homebrew 全量索引与 GitHub Releases 架构直装；支持最多 5 路并发与原生命令行实时进度 |
| **多 Google 账号管理零散**：Chrome 窗口、2FA 验证码、收件箱与日程分散在各处 | **本地加密 Google 账号中心**：自动扫描导入 Chrome 个人资料并隔离直达；macOS 钥匙串 + AES-256-GCM 托管 2FA 动态码；只读 Gmail IMAP 聚合收件箱并自动提取验证码；聚合多账号 `.ics` 日程 |
| **Dock 整理与鼠标滚轮繁琐**：拖几十个图标累、外接鼠标滚轮方向总要进设置翻 | **拖拽 Dock 分组 + 0 延迟滚轮反转**：锁定首组 9 大系统应用（消除 Safari 替身箭头），拖拽调整分组并自动保留 5 条 `.plist` 备份；CoreGraphics FFI 一键 0 延迟反转滚轮方向 |

---

## ✨ 核心功能矩阵

OpenBox 左侧导航分为 **账号管理 · 软件中心 · 局域网 · 工具** 四组，底部是「设置」；安装队列收在顶部图标里，底部状态栏汇总本机环境与网络状态，左上角可一键切换浅色 / 深色主题。菜单栏还有一个快捷面板：

| 分组 | 模块 | 核心能力 | 技术亮点 |
| :---: | :---: | :--- | :--- |
| **工具** | **本机环境** | 芯片架构 / Xcode CLT / Homebrew 检测与静默安装、国内镜像源切换、`~/Documents/<目录>/default` 工作目录初始化 | 进程组级（`process_group` + `killpg`）随时安全终止安装任务 |
| **局域网** | **局域网加速** | 自动发现同 Wi-Fi 活跃网卡、ARP 存活设备与常见代理端口（`1082`/`7890`/`7897`/`6152`/`8888`/`8889`/`10809`），支持手动填写 `HTTP` / `SOCKS5` | 单 Socket UDP ARP 预热 + 并发端口探测 + 真实 204 毫秒级测速，应用内隔离不改系统全局网络 |
| **局域网** | **局域网服务** | 一键共享任意本地目录并生成离线 SVG 二维码；网页端支持列表/相册视图、站内预览灯箱（图/音视频/PDF/代码文本）、双向文字快传及可选上传/新建文件夹 | 零外部依赖内置服务；支持 `Range 206` 流式拖动播放、热切换选项（静态站点/上传/隐藏文件）、默认只读且拦截路径穿越与软链接越权 |
| **软件中心** | **新机启航** | 6 组共 **21 款**装机必备清单，自动扫描本机已装状态并默认勾选缺失项，一键批量安装 | 由 `catalog/featured.json` 的 `starter_pack` 驱动，且与 Dock 默认分组排序对齐 |
| **软件中心** | **发现应用** | `银河系 (42)` 国区常用 · `河外星系 (84)` 外区常用（共 **126 款**精选，**10 大统一分类**）· `Homebrew` 全量检索 · `GitHub` Releases 自动选包直装 | 统一按「Homebrew → GitHub Releases → 官网链接」回退；GitHub 资产自动匹配 `arm64` / `x86_64` 并自动移除 `com.apple.quarantine` |
| **软件中心** | **我的应用** | 自动扫描 `/Applications` 与 `~/Applications`，管理已安装应用与待安装清单 | `sips` 提取原生 `.icns` 高清图标（带哈希缓存）；自动穿透 Steam `run.sh` 壳子识别真实 `.app` 本体；卸载带严格路径白名单校验 |
| **顶部图标** | **安装队列** | 安装 / 更新 / 卸载任务流式日志查看、单任务终止、全部终止、失败重试与官网直达 | macOS 原生 PTY 实时输出原始命令行进度条；默认 5 路并发（1~5 路可调）；内置 `SUDO_ASKPASS` 授权兼容 `.pkg` 类 Cask；原子暂存替换与失败回滚 |
| **工具** | **Dock 整理** | 首组锁定 9 大系统应用；本机应用按无名紧凑横条分组，支持图标拖拽排序、跨组移动、移入「暂不放入 Dock」与空组自动清理 | 默认分组对齐「新机启航」；写入前解析软链接消除替身小箭头；自动导出最近 5 条 `.plist` 备份一键回滚 |
| **账号管理** | **Google 账号** | 扫描导入 Chrome 个人资料并按隔离窗口直达 Gmail/Gemini/AI Studio/NotebookLM/YouTube/Drive/Calendar/Cloud/ChatGPT/Claude/GitHub/X，快捷网站可用齿轮按钮排序与增删；本地 2FA 验证码（TOTP）；Gmail 只读聚合收件箱与验证码自动提取；Google Calendar 私有 `.ics` 多账号日程汇总 | 敏感凭据（2FA 密钥、IMAP 应用专用密码、`.ics` 链接）采用 **AES-256-GCM** 本地加密，主密钥托管于 **macOS 钥匙串**；全链路自动复用「局域网加速」代理 |
| **工具** | **系统调优** | **键鼠与屏幕**（滚轮方向、长按连续输入、触控板三指拖移、防休眠、刘海屏菜单栏紧凑间距）、**访达与程序坞**（隐藏文件、扩展名、路径栏、禁 `.DS_Store`、Dock 零延迟自动隐藏）、**应用修复**（一键解除 Gatekeeper「已损坏」隔离） | Rust FFI 直接调用 `ApplicationServices` 的 `CGSSetSwipeScrollDirection` 实现 0 延迟滚轮反转 |
| **底部** | **设置** | 登录自启（`LaunchAgents`）、安装并发数（1~5 路）、**原生应用内一键自更新**、**浅色 / 深色**主题、菜单栏时间显示、JSON 导入导出，以及 **iCloud Drive / Google Drive** 双云盘配置同步 | 应用内自更新自动匹配架构下载 `.dmg`、校验 Bundle ID 与 `codesign` 签名、原子替换并自动重启；云端同步仅含软件清单，不含敏感账号密钥 |
| **菜单栏** | **快捷面板** | 一键开关局域网加速、局域网服务、防休眠、Night Shift，切换滚轮方向；悬停 Google 账号头像展开快捷网站圆盘 | 谷歌、社交、AI 与游戏开发者平台分四圈展开，展开方式（顺时针 / 发散）和速度可调 |

> [!TIP]
> **窗口与托盘体验**：OpenBox 启动时以默认尺寸（1200×800）在屏幕居中打开；点击窗口关闭按钮会隐藏至后台常驻，点击顶部菜单栏托盘图标或 macOS Dock 图标均可立即重新唤起主窗口。

---

## 📦 下载与安装

### 1. 下载安装包

前往 [**GitHub Releases**](https://github.com/starbycove/OpenBox/releases/latest) 下载安装包：

| Mac 芯片类型 | 适用机型 | 推荐下载文件 |
| :--- | :--- | :--- |
| **Apple Silicon (`arm64`)** | M1 / M2 / M3 / M4 全系列 Mac | `OpenBox_x.x.x_aarch64.dmg` |
| **Intel (`x86_64`)** | 2020 年及更早的 Intel 芯片 Mac | 停在 [v0.0.21](https://github.com/starbycove/OpenBox/releases/tag/v0.0.21)，不再更新 |

双击打开 `.dmg` 后，将 **OpenBox.app** 拖入 `Applications`（应用程序）文件夹即可。

> [!NOTE]
> **后续升级无需手动重新下载**：自 `v0.0.6` 起，检测到新版本后可直接在侧边栏底部或「设置」中点击 **「一键更新」**，应用会自动下载对应架构的 `.dmg`、校验签名、解除隔离属性并原子替换后自动重启。

### 2. 首次打开绕过 macOS Gatekeeper 提示

> [!IMPORTANT]
> 由于开源版本暂未使用付费 Apple Developer ID 签名公证，首次打开若弹出 **「“OpenBox”已损坏，无法打开」** 或 **「无法验证开发者」**，请在「终端（Terminal）」执行以下一行命令移除隔离属性，之后即可正常打开：

```bash
xattr -cr "/Applications/OpenBox.app"
```

---

## 🏗️ 系统架构

```mermaid
flowchart LR
  subgraph UI["React 19 + TypeScript + Tailwind v4 + shadcn/ui"]
    Sidebar["6 分组卡片侧边栏"]
    Pages["11 个核心模块页面"]
    Rail["右侧实时任务轨 + 底栏状态遥测"]
  end

  subgraph Rust["Tauri v2 Rust Core (src-tauri)"]
    Env["env.rs · 环境/镜像/目录/一键自更新"]
    Proxy["proxy.rs · 局域网加速探测与测速"]
    Lan["lan_server.rs · 局域网文件服务与快传"]
    Catalog["catalog.rs · Brew/GitHub 索引"]
    Installer["installer.rs · 并发安装/PTY/安全卸载"]
    Dock["dock.rs · Dock 布局与 5 条备份"]
    Google["google/* · Chrome/TOTP/IMAP/ICS/Drive"]
    Tweaks["tweaks.rs · CoreGraphics FFI 调优"]
    Profile["profile.rs · JSON / iCloud 同步"]
  end

  subgraph macOS["macOS System & Network"]
    Brew["Homebrew & GitHub Releases"]
    LAN["同 Wi-Fi 局域网节点 / 手机平板浏览器"]
    GoogleSvc["Chrome Profiles / Gmail IMAP / Calendar ICS"]
    System["defaults / CoreGraphics FFI / Keychain / scutil"]
    Cloud["iCloud Drive / Google Drive / LaunchAgents"]
  end

  UI <-->|"Tauri IPC / Event Stream"| Rust
  Proxy -->|"代理注入"| Installer
  Proxy -->|"代理注入"| Env
  Proxy -->|"代理注入"| Google
  Proxy -->|"并发探测 & 204 测速"| LAN
  Lan <-->|"HTTP / Range 206 / 二维码"| LAN
  Installer -->|"PTY & 进程组管控"| Brew
  Catalog -->|"索引与 Release 解析"| Brew
  Google <-->|"TLS IMAP / HTTPS / Profile 启动"| GoogleSvc
  Google -->|"AES-256-GCM 主密钥"| System
  Google -->|"本机挂载目录同步"| Cloud
  Dock --> System
  Tweaks --> System
  Env --> System
  Profile --> Cloud
```

---

## Windows

Windows 桌面版和 macOS 是同一款 OpenBox，安装引擎是系统里的 **winget**（Microsoft App Installer）。没有 winget 时引导安装 App Installer，不捆绑 Scoop 或 Chocolatey，也不从 GitHub Release 下载安装包来装第三方软件。需要管理员权限时交给 Windows UAC。总览在 [#17](https://github.com/starbycove/OpenBox/issues/17)。macOS 上的 Homebrew、Dock、访达和系统调优仍只在 macOS 构建里编译。

W3 在 Windows 上补上这四项：

- **局域网加速**只作用于应用内下载。开启后，这一次 `winget` 会带上 `--proxy`，子进程也会带上 `http_proxy` / `https_proxy`。不会改 Windows 系统全局代理，也不会在关闭时加 `--no-proxy`，所以系统自己的代理仍然有效。
- **局域网传文件**和 Mac 版同一类能力：同一套 `_openbox._tcp` 服务和 HTTP / 配对接口。Windows 用系统 DNS Service API 做 mDNS 广播，用资源管理器打开目录。安卓伴侣端协议没有改。
- **系统托盘快捷面板**可以打开主窗口、开关局域网加速、查看局域网服务、切换主题、设置登录自启和安装并发（1 到 5）。登录自启写在当前用户的 `Run` 项。不做程序坞、访达、Gatekeeper 或滚轮方向。
- **GitHub Release**：推送 `v*` 版本标签时，`release.yml` 会构建 NSIS 安装包并上传到该 Release。这个说明不代表已经发布了新版本。

---

## 🛠️ 本地开发与构建

### 环境要求

- **操作系统**：macOS 12.0 Monterey 及以上
- **Node.js**：`>= 20`（推荐使用 `pnpm` 包管理器）
- **Rust**：`stable` 工具链（通过 `rustup` 安装）及 Xcode Command Line Tools

### 快速启动

```bash
# 1. 克隆仓库
git clone https://github.com/starbycove/OpenBox.git
cd OpenBox

# 2. 安装前端依赖
pnpm install

# 3. 启动 Tauri 桌面开发模式（支持前端 Vite HMR 与 Rust 自动重编）
pnpm tauri dev
```

### 生产构建

```bash
# 检查前端 TypeScript 类型与 Vite 打包
pnpm build

# 检查 Rust 后端代码
cargo check --manifest-path src-tauri/Cargo.toml

# 打包 macOS 正式版 .app 与 .dmg 安装包（输出至 src-tauri/target/release/bundle/）
pnpm tauri build
```

### 目录结构

```text
OpenBox/
├── .github/workflows/
│   ├── release.yml                # 手动触发的 macOS (arm64) 云端打包与发版流水线
│   └── pages.yml                  # GitHub Pages 官网自动部署流水线
├── catalog/
│   └── featured.json              # 126 款精选 Mac 软件目录（银河系 42 + 河外星系 84，10 大分类 + 21 款新机启航）
├── docs/
│   └── index.html                 # GitHub Pages 在线展示主页与版本更新日志
├── src/                           # React 19 + TypeScript + Tailwind CSS v4 前端
│   ├── components/
│   │   ├── ui/                    # shadcn/ui 基础组件与分组 Sidebar 原语
│   │   ├── AppIcon.tsx            # 应用图标渲染与降级组件
│   │   ├── SourceBadge.tsx        # 软件来源标识徽章
│   │   ├── Sidebar.tsx            # 6 分组内嵌卡片槽左侧导航栏（含自更新与主题切换）
│   │   ├── RightToolRail.tsx      # 右侧实时任务抽屉轨
│   │   └── StatusBar.tsx          # 底部全宽环境与服务状态栏
│   ├── lib/
│   │   ├── appGroups.ts           # 统一软件分类、新机启航排序对齐与本地应用归类
│   │   ├── appMatch.ts            # 本地已装应用与清单匹配逻辑
│   │   ├── qrcode.ts              # 离线 SVG 二维码生成器（供局域网共享使用）
│   │   └── starVault.ts           # 「新机启航」21 款装机清单解析
│   └── pages/                     # 11 个核心模块页面
│       ├── EnvPrepPage.tsx        # 本机环境（检测、Homebrew 安装、镜像源、工作目录）
│       ├── ProxyPage.tsx          # 下载加速（局域网节点自动发现、测速、独立代理通道）
│       ├── LanServerPage.tsx      # 文件共享（目录共享、二维码、文字快传、实时日志）
│       ├── StarterPackPage.tsx    # 新机启航（21 款装机必备勾选与一键批量安装）
│       ├── DiscoverPage.tsx       # 发现应用（银河系/河外星系/Homebrew/GitHub）
│       ├── MyAppsPage.tsx         # 已装应用（本机扫描 + 待安装清单）
│       ├── QueuePage.tsx          # 任务队列（原生 PTY 进度条 + 并发控制与取消）
│       ├── DockPage.tsx           # Dock 整理（固定首组、横条拖拽、5 条备份回滚）
│       ├── GoogleAccountsPage.tsx # Google 账号（Chrome 隔离、2FA、Gmail IMAP、日历与 Drive 同步）
│       ├── QuickTweaksPage.tsx    # 快捷调优（0 延迟滚轮切换、Finder/Dock 调优、系统面板直达）
│       └── SettingsPage.tsx       # 偏好设置（开机自启、并发数、一键更新、三主题、云盘同步）
└── src-tauri/                     # Tauri v2 + Rust 后端
    └── src/
        ├── commands/
        │   ├── env.rs             # 本机环境、镜像源、工作目录、应用内一键自更新
        │   ├── proxy.rs           # 局域网代理扫描、测速与统一代理构建
        │   ├── lan_server.rs      # 零依赖局域网 HTTP 文件服务与文字快传
        │   ├── lan_web_ui.html    # 局域网网页端（列表/相册、灯箱预览、上传与快传）
        │   ├── catalog.rs         # Homebrew 索引检索与 GitHub Releases 解析
        │   ├── installer.rs       # 并发安装、PTY 输出、安全卸载与 Steam 本体解析
        │   ├── dock.rs            # Dock 布局写入与 5 条 .plist 备份回滚
        │   ├── tweaks.rs          # CoreGraphics FFI 滚轮反转与系统偏好调优
        │   ├── profile.rs         # JSON 导入导出与 iCloud Drive 同步
        │   └── google/            # Google 账号模块（chrome / storage / totp / imap / calendar / drive）
        ├── models.rs              # 前后端共享数据结构
        └── lib.rs                 # 窗口自适应高度、菜单栏托盘、Dock Reopen 与命令注册
```

---

## ❓ 常见问题 (FAQ)

<details>
<summary><strong>Q1：启用「局域网加速」后，会影响我 Mac 上浏览器或其他软件的网络吗？</strong></summary>
<br/>
不会。OpenBox 的加速通道是<strong>应用内隔离</strong>的——它只作用于 OpenBox 自身发起的 <code>brew</code>、GitHub 下载、应用内自更新以及 Google 账号中心请求，不会修改 macOS 的全局系统网络设置。
</details>

<details>
<summary><strong>Q2：局域网设备已开启代理共享，为什么「自动发现」没扫出来？</strong></summary>
<br/>
请确认两点：<br/>
1. 共享设备与 Mac 连接在<strong>同一个 Wi-Fi / 局域网</strong>下（且路由器未开启 AP 隔离）；<br/>
2. 对应工具内已打开<strong>「允许局域网连接」</strong>（默认扫描常见端口：<code>1082</code> / <code>7890</code> / <code>7897</code> / <code>6152</code> / <code>8888</code> / <code>8889</code> / <code>10809</code>）。若使用了自定义端口，可在页面下方手动输入 <code>IP:端口</code> 测试并启用。
</details>

<details>
<summary><strong>Q3：「Dock 整理」点击一键应用后，如果不喜欢怎么恢复原来的 Dock？</strong></summary>
<br/>
每次点击「一键应用」前，OpenBox 都会自动将你当前的 Dock 完整导出为 <code>.plist</code> 备份（保存在 <code>~/Library/Application Support/com.starbycove.openbox/dock-backups/</code>，最多保留最近 5 条）。在「Dock 整理」页面底部点击任意一条备份右侧的<strong>「恢复此备份」</strong>即可还原。
</details>

<details>
<summary><strong>Q4：「Google 账号」里的 2FA 密钥、Gmail 应用专用密码存在哪里？会同步到云端吗？</strong></summary>
<br/>
所有敏感凭据（2FA 密钥、IMAP 应用专用密码、日历私有 <code>.ics</code> 链接）均使用 <strong>AES-256-GCM</strong> 加密保存在本机 <code>~/Library/Application Support/com.starbycove.openbox/google_secrets.enc</code>，加密主密钥托管于 <strong>macOS 系统钥匙串（Keychain）</strong>。无论是 iCloud Drive、Google Drive 同步还是 JSON 导出，都<strong>只同步软件清单与普通配置，不会上传或导出任何账号密钥</strong>。
</details>

---

## 🤝 参与贡献

欢迎通过 [Issues](https://github.com/starbycove/OpenBox/issues) 反馈 Bug 或提出新软件收录建议，也欢迎提交 Pull Request：

1. Fork 本仓库并创建特性分支（`git checkout -b feat/your-feature`）
2. 确保前端与 Rust 均无编译警告（`pnpm build && cargo check --manifest-path src-tauri/Cargo.toml`）
3. 提交遵循 Conventional Commits 规范的 Commit 并发起 PR

---

## 📄 开源协议

本项目基于 [**MIT License**](https://github.com/starbycove/OpenBox/blob/main/LICENSE) 开源，免费供个人与商业使用。
