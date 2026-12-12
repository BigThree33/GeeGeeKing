# GeeGeeKing

![status](https://img.shields.io/badge/status-in%20development-orange?style=flat-square)
![platform](https://img.shields.io/badge/platform-Windows-0078D6?style=flat-square)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React-TypeScript-61DAFB?style=flat-square&logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white)

> 一个 2D 像素风的桌面待办小工具。每一条待办都是一根木头：截止时间越近，火烧得越旺；逾期化为灰烬，完成后浇水，让它重新长出新芽。

当前版本是面向个人使用和小范围分享的 Windows 桌面应用。Windows x64 安装包可从 [GitHub Releases](https://github.com/BigThree33/GeeGeeKing/releases) 下载，产品需求见 [PRD.md](PRD.md)，焦急状态规则见 [URGENCY_RULES.md](URGENCY_RULES.md)。

## 动画风格

默认风格是**燃烧的木头**：事项名称与剩余倒计时直接显示在木头上，动画也直接作用在木头上。

| 状态 | 表现 |
| --- | --- |
| 不急 | 剩余超过 24 小时。普通木头，带着微风嫩叶和漂浮光尘 |
| 急 | 剩余超过 2 小时且不超过 24 小时。火焰变大，火星四溅 |
| 急死了 | 剩余 2 小时以内（含 2 小时）。整根木头猛烈燃烧 |
| 逾期 | 截止时间已到，木头变成焦木与灰烬 |
| 浇水 | 点击木头完成待办后，水浇灭火焰，蒸汽升起 |
| 完成 | 灭火之后长出绿芽与小花 |

### 素材雪碧图

下面展示当前 V4 木头素材的原始雪碧图（每张 PNG 包含 12 帧）。把素材包下载到本地后，双击 [preview.html](GeeGeeKing-wood-v4/preview.html) 即可离线预览动画。

| 状态 | 雪碧图 |
| --- | --- |
| 不急 | ![不急：普通木头与嫩叶](GeeGeeKing-wood-v4/sprites/calm.png) |
| 急 | ![急：暖焰与火星](GeeGeeKing-wood-v4/sprites/urgent.png) |
| 急死了 | ![急死了：烈焰与爆裂火花](GeeGeeKing-wood-v4/sprites/critical.png) |
| 逾期 | ![逾期：焦木与灰烬](GeeGeeKing-wood-v4/sprites/overdue.png) |
| 浇水 | ![浇水：灭火与蒸汽](GeeGeeKing-wood-v4/sprites/watering.png) |
| 完成 | ![完成：绿芽与小花](GeeGeeKing-wood-v4/sprites/done.png) |

## 功能亮点

- **极速新增与全局呼出**：
  - 全局快捷键 `Alt+Shift+G`（被占用时自动回退 `Ctrl+Alt+G`）可从任意窗口唤起 GeeGeeKing 并自动对焦输入框；窗口内支持 `Ctrl+N` / `/` / `N` 呼出，`Enter` 直接保存，`Esc` 收起。
  - 支持单行自然语言时间解析（例如 `发周报 18:00`、`明天上午9点 开会`、`30分钟后 关火`、`12月15日 交总结`）与快捷时间胶囊（`半小时`、`1小时`、`2小时`、`3小时`、`自定义` 2D 像素日期时间选择器），实时预览截止时间与紧迫度。
- **防误触与可逆操作**：
  - 窗口刚恢复焦点后有 `180ms` 防误触保护，单击激活窗口不会误把木头浇灭。
  - 完成、收起或批量清理逾期灰烬后，底部弹出 5 秒撤销条并支持 `Ctrl+Z` 一键撤销。
- **编辑、续柴延期与历史木堆**：
  - 点击每根木头右侧 `✎` 或右键木头，即可修改标题或一键延期续柴；逾期多条灰烬支持一键无负担清理。
  - 顶部「历史」抽屉可查看今日已完成、往日记录与已收起事项，支持一键「放回」或「重燃」。
- **排序与按日收起**：
  - 未完成事项按截止时间由近到远排列；完成待办播完浇水动画后自动沉底，次日零点后归入历史。
- **轻量桌面体验**：
  - 单实例防多开、自动记住窗口位置/大小与置顶状态、按状态阈值精准调度计时器并在窗口隐藏时暂停雪碧图动画。
  - 数据仅保存在本地 `%APPDATA%\com.gegeeking.app\todos.json`（含写前滚动备份 `.bak` 与读写文件锁），无账号、不联网。

## 后续风格

以下方向已经规划，暂未在当前版本实现：

- **引线炸弹**：引线随剩余时间变短，急死了时末端火花狂闪；完成就是剪断引线。
- **头上着火的小人**：不急时睡觉冒 Zzz，急时快步走，急死了时头顶着火狂奔；完成后擦汗喝水。
- **冰块融化**：越接近截止化得越多，急死了时只剩一小块在晃；完成后重新冻成冰雕。
- **蜡烛**：随时间真的烧短，急死了时火苗狂闪将灭。
- **气球**：不断充气变大，逾期时爆掉。

## 技术栈

| 用途 | 选择 | 说明 |
| --- | --- | --- |
| 桌面端框架 | Tauri 2 | 窗口置顶、全局快捷键、单实例、窗口状态持久化 |
| 前端框架 | React 19 + TypeScript + Vite | 界面、自然时间解析与像素雪碧图动画 |
| 数据存储 | 本地 JSON 文件 | 异步文件读写锁 + 原子替换 + 滚动备份 |

## 开发与测试

开发环境需要：

- Windows 10 / 11
- Node.js 20+ 与 npm
- Rust stable >= 1.89（`x86_64-pc-windows-msvc`）
- Visual Studio C++ 生成工具 & WebView2 运行时

```powershell
npm ci
npm run tauri dev
```

运行前端构建、单测与 Rust 测试 / Clippy：

```powershell
npm run build
npm test
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

生成 Windows 安装包：

```powershell
npm run tauri build
```

生成的 `*-setup.exe` 位于 `src-tauri/target/release/bundle/nsis/`。待办保存在 `%APPDATA%\com.gegeeking.app\todos.json`，窗口位置与置顶状态保存在同目录 `window-state.json`。

## 项目文档

- [PRD.md](PRD.md)：产品需求与迭代记录。
- [URGENCY_RULES.md](URGENCY_RULES.md)：焦急状态判定规则、刷新机制与可见范围说明。
- [GeeGeeKing-wood-v4/README.md](GeeGeeKing-wood-v4/README.md)：木头素材说明与离线预览包。
