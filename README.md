<p align="center">
  <img src="src-tauri/icons/icon-v2.png" alt="GeeGeeKing 图标" width="72" height="72" />
</p>

<h1 align="center">GeeGeeKing</h1>

<p align="center">
  一个 2D 像素风的 Windows 桌面待办小工具。<br/>
  每条待办都是一根木头：越接近截止火烧得越旺；逾期化为焦木灰烬；完成后浇水灭火，长出绿芽与小花。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Windows-0078D6?style=flat-square" alt="Windows" />
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/React-19%20%2B%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19 + TypeScript" />
  <img src="https://img.shields.io/badge/Vite-7-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite 7" />
</p>

---

## 木头状态一览

每条待办直接以木头卡片呈现，标题与剩余倒计时叠加在木身上，焦急状态根据剩余时间自动切换（均为 12 帧 2D 像素循环动画）：

| 状态 | 触发条件 | 左侧印章 | 实际动效 |
| --- | --- | --- | --- |
| **不急** (`calm`) | 剩余时间 > 24 小时 | 无 | ![不急：普通木头与嫩叶](docs/wood-v4/calm.gif) |
| **急** (`urgent`) | 2 小时 < 剩余时间 ≤ 24 小时 | `G` | ![急：暖焰与火星](docs/wood-v4/urgent.gif) |
| **急死了** (`critical`) | 0 < 剩余时间 ≤ 2 小时 | `GG!` | ![急死了：烈焰与爆裂火花](docs/wood-v4/critical.gif) |
| **灰烬** (`overdue`) | 剩余时间 ≤ 0（已逾期） | `G了` | ![逾期：焦木与灰烬](docs/wood-v4/overdue.gif) |
| **浇水** (`watering`) | 点击未完成木头后播放过渡 | 无 | ![浇水：灭火与蒸汽](docs/wood-v4/watering.gif) |
| **完成** (`done`) | 浇水结束后呈现，次日自动归入历史 | `DONE` | ![完成：绿芽与小花](docs/wood-v4/done.gif) |

> 完整状态判定边界见 [URGENCY_RULES.md](URGENCY_RULES.md)。

---

## 核心特性

- **极速新增，3 秒添柴**
  - 全局快捷键 `Alt+Shift+G`（被占用时自动回退 `Ctrl+Alt+G`）可从任意软件直接唤起窗口并自动聚焦输入框；窗口内支持 `Ctrl+N` / `/` / `N` 呼出，`Enter` 直接保存，`Esc` 收起。
  - 支持自然语言时间识别（如 `发周报 18:00`、`今晚8点半 健身`、`明天上午9点 开会`、`30分钟后 关火`、`发版本 2h`、`12月15日 交总结`），实时预览截止时间与紧迫度。
  - 内置 `半小时`、`1小时`、`2小时`、`3小时` 预制时间，以及与木头同风格的 2D 像素自定义日期时间选择器。
- **顺手交互与防误触**
  - 窗口刚恢复焦点后有 `180ms` 防误触保护，点击激活窗口不会误把木头浇灭。
  - 完成、收起或批量清理逾期灰烬后均提供 5 秒底部撤销条（支持 `Ctrl+Z` 撤销）。
  - 点击木头右侧 `✎` 或右键木头，即可修改标题或一键续柴延期；逾期多条灰烬可一键无负担清理。
- **系统托盘、开机自启与到期提醒**
  - 关闭窗口自动收入右下角系统托盘，保持全局热键与后台提醒随时在线；左键托盘图标唤出窗口，右键托盘菜单支持「显示主窗口 / 快速新增待办 / 20分钟内到期提醒 / 开机自启 / 退出」。
  - 未完成待办剩余时间小于 20 分钟时自动发送 Windows 系统通知（每条截止时间提醒一次，延期续柴后自动重新武装）。
  - 未完成事项按截止时间升序排在上方，完成的绿芽播完动画后自动沉底，次日零点后归入顶部「历史」抽屉，支持一键「放回」「重燃」或「彻底删除」。
  - 单实例防多开、自动记住窗口位置/大小与置顶状态；按阈值精准唤醒计时器，窗口隐藏时暂停雪碧图动画。
  - 纯本地离线运行，无账号、不联网；数据采用读写文件锁 + 原子替换 + 写前滚动备份。

---

## 快捷键速查

| 快捷键 | 作用 |
| --- | --- |
| `Alt+Shift+G`（回退 `Ctrl+Alt+G`） | 全局唤起 GeeGeeKing 并自动聚焦新增框 |
| `Ctrl+N` / `/` / `N` | 窗口内展开并聚焦新增框 |
| `Enter` / `Esc` | 保存待办 / 收起面板或返回木堆 |
| `Ctrl+Z` | 5 秒内撤销刚刚的完成、收起或清理操作 |
| 右键木头 / 点击 `✎` | 编辑标题或一键续柴延期 |

---

## 目录结构

```text
GeeGeeKing/
├── docs/wood-v4/           # 6 种木头状态的 2D 像素预览 GIF
├── src/
│   ├── App.tsx             # 主界面与全局交互编排
│   ├── components/         # QuickAddBar / EditTodoBar / PixelDateTimePicker / WoodTodo / HistoryPanel
│   ├── styles/             # app.css / wood.css / picker.css
│   ├── utils/              # urgency / timeParser / calendar / scheduler 及单元测试
│   └── assets/sprites/     # 12 帧木头雪碧图资源
└── src-tauri/
    ├── src/                # main.rs / storage.rs / window_state.rs / tray.rs / reminder.rs
    ├── icons/              # 暖棕像素木堆应用图标 (icon-v2)
    └── tauri.conf.json     # Tauri 窗口、CSP 与 NSIS 打包配置
```

---

## 本地开发与打包

### 环境要求

- Windows 10 / 11（内置 WebView2 运行时）
- Node.js 20+ 与 npm
- Rust stable >= 1.89（`x86_64-pc-windows-msvc`）与 Visual Studio C++ 生成工具

### 常用命令

```powershell
# 安装前端依赖
npm ci

# 启动桌面端开发预览（PowerShell 若禁用 .ps1 脚本可改用 npm.cmd）
npm run tauri dev

# 类型检查、构建与前端单测
npm run build
npm test

# Rust 单元测试与 Clippy 检查
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# 打包 Windows NSIS 安装包
npm run tauri build
```

安装包输出在 `src-tauri/target/release/bundle/nsis/`，也可前往 [GitHub Releases](https://github.com/BigThree33/GeeGeeKing/releases) 获取。

### 本地数据路径

- 待办数据：`%APPDATA%\com.gegeeking.app\todos.json`（写入前自动保留 `todos.bak` 滚动备份）
- 窗口状态：`%APPDATA%\com.gegeeking.app\window-state.json`
