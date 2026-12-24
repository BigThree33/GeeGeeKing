# GeeGeeKing 任务层级、关系与 AI 智能体接入设计

更新日期：2026-12-24

文档状态：设计稿（未实现）。第 9 节的待确认项暂按“建议值”设计。

---

## 0. 背景与目标

GeeGeeKing 目前的每条待办都是**互相独立**的一根木头，只有“名称 + 截止时间”两个字段。接入 Codex、Antigravity 等 AI 智能体后，会出现以下新需求：

- AI 接到一个大任务（比如“按 Figma 稿还原首页”）后，会**拆成若干步骤**，需要“大任务包含小任务”的层级；
- 某些步骤要等其他步骤完成后才能开始，需要**前置依赖**；
- AI 遇到阻塞时，需要**把一件事交给用户**（比如“请提供字体授权”），并且这件事要和 AI 自己的任务关联起来；
- AI 一轮回复结束不等于任务完成，需要比“未完成 / 已完成”更细的**状态**。

本文档统一给出数据结构、状态机、接口（Tauri / MCP / CLI / Hooks）和 UI 设计。

---

## 1. 实施顺序

**结论：数据模型先行 → MCP 与最小 UI → 实际使用一段时间 → 再决定是否做大视图。**

```mermaid
flowchart LR
    A["① 数据模型 v2<br/>0.5-1 天"] --> B["② MCP + 视图 A<br/>缩进 / 折叠 / 进度"]
    B --> C["③ 用 Codex 实际跑一周<br/>收集真实层级数据"]
    C --> D["④ 再决定是否做大视图<br/>营地 / 时间轴 / 画布"]
```

| 选项 | 问题 |
| --- | --- |
| 先在扁平模型上做 MCP | MCP 的工具参数（`parent_id`、`status`）和 AGENTS.md 约定都由数据模型决定，之后加层级时都要重写 |
| 先大改界面 | 投入大，而且现在还不知道 AI 实际会产生什么样的任务结构 |
| ✅ 数据模型先行 | 数据结构一次定好，MCP 和 UI 并行开发；UI 从“能用”开始，根据真实数据逐步升级 |

---

## 2. 关系模型

只做三种关系，都用“火”来比喻：

| 关系 | 比喻 | 含义 | 约束 |
| --- | --- | --- | --- |
| **包含**（大任务 ⊃ 小任务） | 🔥 **柴堆**：大任务是一堆篝火，小任务是里面的木头 | AI 的任务和拆出的步骤；用户自己的“出差准备”和下面的各项 | **最多两层**，子任务不能再有子任务 |
| **前置**（A 完成后 B 才能开始） | 🧨 **引线**：A 浇灭时，引线把 B 点燃 | 定稿后才能开发；拿到授权后才能继续 | 必须是有向无环图（DAG），写入时检测环 |
| **交接**（AI → 用户） | ✨ **火种**：AI 递给用户一颗火种 | `request_user` 生成的待办 | 不是独立的关系类型，等于 `owner=me` 的子任务加一条阻塞父任务的前置关系 |

不做“相关”这种弱关联：它在小窗口里只会增加视觉噪音，界面也不会因此有任何不同表现。

### 2.1 湿木头（被阻塞）

如果一个任务的前置任务还没完成，它就处于**被阻塞**状态：

- 显示为偏蓝灰、带水滴的**湿木头**，**不燃烧**；
- 不参与紧迫度排序（排在同级未阻塞任务之后），也**不触发到期提醒**；
- 前置任务全部完成后，播放一段“引线燃烧”动画，然后转为正常的燃烧状态。

---

## 3. 数据结构 v2

### 3.1 文件结构

`%APPDATA%\com.gegeeking.app\todos.json` 从 v1 的裸数组升级为带版本号的结构：

```jsonc
{
  "version": 2,
  "todos": [
    {
      "id": "a1",
      "title": "还原 Figma 首页",
      "deadline": 1766570400000,     // 一级任务必填；子任务可以为 null，表示继承父任务
      "completed": false,
      "completedAt": null,
      "dismissed": false,
      "parentId": null,              // 包含关系，最多两层
      "status": "doing",             // doing | waiting_you | review | done
      "owner": "codex",              // me | codex | antigravity | ...
      "order": 0,                    // 同一父任务下的手动排序
      "camp": null,                  // 营地分组（可选，手动设置时优先）
      "source": {                    // 由 AI 创建时填写
        "agent": "codex",
        "sessionId": "019b...",
        "cwd": "E:\\GeeGeeKing"
      },
      "evidence": null,              // submit_for_review 时提交的验收证据
      "createdAt": 1766480000000
    },
    {
      "id": "a1-3",
      "title": "Hero 区块",
      "deadline": null,
      "parentId": "a1",
      "owner": "codex",
      "order": 2,
      "completed": false,
      "dismissed": false
    }
  ],
  "links": [
    { "from": "a1-3", "to": "a1-4", "kind": "blocks" }  // a1-3 完成前，a1-4 不能开始
  ]
}
```

### 3.2 Rust 结构（`geegeeking-core`）

```rust
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    pub version: u32,                 // 当前为 2
    pub todos: Vec<Todo>,
    #[serde(default)]
    pub links: Vec<Link>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub title: String,
    pub deadline: Option<u64>,        // 一级任务必填，子任务可以为空
    pub completed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<u64>,
    #[serde(default)]
    pub dismissed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<TodoStatus>,   // 为空时由 completed 推导
    #[serde(default = "Owner::me")]
    pub owner: String,
    #[serde(default)]
    pub order: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camp: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus { Doing, WaitingYou, Review, Done }

#[derive(Serialize, Deserialize)]
pub struct Link { pub from: String, pub to: String, pub kind: LinkKind }

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkKind { Blocks }
```

### 3.3 前端类型（`src/utils/urgency.ts`）

```ts
export type TodoStatus = "doing" | "waiting_you" | "review" | "done";

export interface TodoItem {
  id: string;
  title: string;
  deadline: number | null;
  completed: boolean;
  completedAt?: number;
  dismissed: boolean;
  parentId?: string;
  status?: TodoStatus;
  owner: string;            // "me" | "codex" | "antigravity" | ...
  order: number;
  camp?: string;
  source?: { agent: string; sessionId?: string; cwd?: string };
  evidence?: unknown;
  createdAt?: number;
}

export interface TodoLink { from: string; to: string; kind: "blocks" }

export interface TodoStore { version: 2; todos: TodoItem[]; links: TodoLink[] }
```

### 3.4 迁移

| 情况 | 处理 |
| --- | --- |
| 读到 v1 裸数组 | 在内存中包成 `{version: 2, todos, links: []}`，旧字段原样保留，`owner` 默认为 `me` |
| v1 第一次写回 | 写入前额外复制一份 `todos.v1.bak`，保留 v1 原文件 |
| 读到比当前程序更高的 `version` | 只读打开并提示“数据来自更新版本的 GeeGeeKing”，禁止写入，防止旧版本把新字段丢掉 |

### 3.5 写入校验规则

| 规则 | 说明 |
| --- | --- |
| 层级 ≤ 2 | `parentId` 指向的任务本身不能再有 `parentId`；一个有子任务的柴堆也不能被挂到其他任务下 |
| 一级任务必须有截止时间 | 子任务的 `deadline` 可以为 null；如果填写，不能晚于父任务的截止时间（超过时提示，并给出“同时延长父任务”的选项） |
| 新截止时间必须晚于当前时间 | 沿用现有规则：只改标题时允许保留已过期的截止时间 |
| 前置关系无环 | `Link` 写入前用 DFS 检测是否成环，不允许自己指向自己 |
| 删除级联 | 删除柴堆时一起删除子任务，以及所有涉及这些任务的 `links` |
| 移出柴堆 | 子任务没有自己的截止时间时，把继承来的截止时间固化下来 |

### 3.6 `TodoChange` 变更

在现有 `Add / Edit / Complete / Uncomplete / Dismiss / Restore / DismissMany / RestoreMany / Delete` 的基础上新增：

```rust
AddChild   { id: String, parent_id: String, title: String, deadline: Option<u64>, owner: Option<String> },
Move       { id: String, parent_id: Option<String> },        // 拖进柴堆 / 拆出来
Reorder    { parent_id: Option<String>, ids: Vec<String> },
Link       { from: String, to: String },
Unlink     { from: String, to: String },
SetStatus  { id: String, status: TodoStatus },
SubmitForReview { id: String, evidence: serde_json::Value },
SetCamp    { id: String, camp: Option<String> },
```

`Add` 增加可选字段 `owner`、`source`、`camp`。

---

## 4. 状态机与派生规则

### 4.1 存储状态 `status`

```mermaid
stateDiagram-v2
    [*] --> doing : 新建 / begin_task
    doing --> waiting_you : request_user
    waiting_you --> doing : 用户回复 / 火种完成
    doing --> review : submit_for_review / 子任务全部完成
    review --> doing : 用户打回
    review --> done : 用户点击确认（浇水）
    doing --> done : 用户直接点击完成（owner = me 的独立木头）
    done --> doing : 撤销完成
```

- `completed` 字段继续保留以兼容旧数据，规则是 `completed == (status == done)`。
- 普通独立木头（`owner=me`，没有子任务）沿用现在的交互：单击就浇水完成，不经过 `review`。

### 4.2 显示状态 `WoodState`

由 `getTodoState(todo, store, now)` 推导，判断优先级从上到下：

| 优先级 | WoodState | 条件 | 精灵图 | 角标 |
| --- | --- | --- | --- | --- |
| 1 | `watering` | 正在播放浇水动画 | watering | — |
| 2 | `done` | `completed` | done | DONE |
| 3 | `review` | `status == review` | **review（新：冒青烟）** | 验 |
| 4 | `blocked` | 存在未完成的前置任务 | **blocked（新：湿木头）** | 湿 |
| 5 | `overdue` | 有效截止时间已过 | overdue | G了 |
| 6 | `critical` | 剩余 ≤ 2 小时 | critical | GG! |
| 7 | `urgent` | 剩余 ≤ 24 小时 | urgent | G |
| 8 | `calm` | 其余情况 | calm | — |

`waiting_you` 不单独占一个精灵图，而是在木头右上角叠加一个 ✨ 火种图标，木头本身照常燃烧，因为等待用户期间截止时间仍在推进。

### 4.3 柴堆聚合规则

| 维度 | 规则 |
| --- | --- |
| 有效截止时间 | 子任务：`deadline ?? parent.deadline`。柴堆：min(自身截止时间, 所有未完成、未阻塞子任务的有效截止时间) |
| 火势 | 柴堆的紧迫度按“有效截止时间”计算，所以任何一根子木头“急死了”，整堆都会烧得很旺 |
| 排序 | 一级：未完成在前，按有效截止时间升序；同一柴堆内：按 `order` 排，阻塞的排在后面 |
| 进度 | `已完成子任务数 / 子任务总数`，显示在柴堆角标上 |
| 全部完成 | 最后一根子木头完成时，柴堆自动进入 `review`；用户点击柴堆确认后，整堆依次浇灭 |
| 逾期 | 子任务逾期变成灰烬，不影响兄弟任务；柴堆显示“灰烬 ×N”提示 |
| 提醒 | 到期提醒按子任务的**有效截止时间**逐个判断，阻塞中的任务不提醒 |

---

## 5. 接口设计

### 5.1 Tauri（App 内部）

| 接口 | 变化 |
| --- | --- |
| `list_todos` | 返回值从 `Todo[]` 改为 `TodoStore`（包含 `links`） |
| `update_todos(change)` | 支持第 3.6 节新增的 `TodoChange`，返回 `TodoStore` |
| 事件 `geegeeking://todos-changed` | **新增**。Rust 端用 `notify` 监听数据目录（防抖 150ms，只处理 `todos.json`），外部进程（MCP / CLI）写入后通知前端静默刷新，同时唤醒提醒线程 |

### 5.2 MCP Server（`geegeeking-mcp.exe`，stdio）

基于官方 Rust SDK `rmcp` 实现，直接复用 `geegeeking-core` 的 `update_todos_at`，与 App 共用同一把文件锁。所有返回值都带上 `now` 和时区。

**基础工具**

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `list_todos` | `filter?`、`camp?` | 按树形结构返回，包含有效截止时间、显示状态、进度、阻塞原因 |
| `find_todos` | `query` | 按标题模糊匹配，返回候选列表 |
| `add_todo` | `title`、`deadline`（ISO 8601）或 `in_minutes`、`parent_id?` | 新增木头；传了 `parent_id` 就作为子任务 |
| `edit_todo` | `id`、`title?`、`deadline?` | 修改标题或截止时间（续柴延期） |
| `complete_todo` / `uncomplete_todo` | `id` 或 `query` | 完成 / 撤销完成；匹配到多条时返回候选列表 |
| `link_todos` / `unlink_todos` | `from`、`to` | 建立 / 删除前置关系 |
| `delete_todo` | `id` | 标注 `destructiveHint` |

**AI 工作流工具**（面向“AI 自己的任务”）

| 工具 | 参数 | 行为 |
| --- | --- | --- |
| `begin_task` | `title`、`deadline?`、`steps[]`、`camp?` | 认领当前目录（cwd）下由 hook 生成的草稿柴堆（没有草稿就新建），写入标题和子步骤，`status=doing` |
| `update_step` | `step`（id 或序号）、`state: done/doing` | 勾掉或重新打开一个子步骤 |
| `request_user` | `title`、`detail?` | 新建一根 `owner=me` 的子木头（火种），并让它阻塞当前任务；柴堆转为 `waiting_you` |
| `submit_for_review` | `summary`、`evidence` | 服务端校验：所有非火种子步骤都已完成，且 `evidence` 不为空，否则返回错误“还有 N 步未完成”；校验通过后进入 `review` |

> 同一个 exe 还提供 CLI 子命令（`geegeeking-mcp list` / `add` / `done` …），供不支持 MCP 的智能体和脚本使用。

### 5.3 Codex Hooks（`.codex/hooks.json`）

由 hooks 负责保证“一定会建档、一定会收尾”，不依赖模型是否自觉：

| Hook | 逻辑 |
| --- | --- |
| `UserPromptSubmit` | 当前 `cwd` 没有进行中的 AI 柴堆时，新建一个**草稿柴堆**（标题取 prompt 前 30 字，记录 `sessionId`）；如果有处于 `waiting_you` 的柴堆，就把它的火种子木头标记完成，柴堆恢复为 `doing` |
| `Stop` | ① 草稿始终没有被 `begin_task` 认领时，说明只是普通对话，静默删除草稿；② 状态为 `doing`，且既没有提交验收，也没有在等用户时，以**退出码 2** 拦住 Codex，提示它调用 `submit_for_review` 或 `request_user`；③ 如果 `stop_hook_active` 为 true（已经拦过一次），就直接改成 `waiting_you` 并放行，防止死循环 |

### 5.4 AGENTS.md 协议片段

```md
## GeeGeeKing 任务协议
- 预计需要多个步骤的任务，第一步先调用 begin_task 认领当前草稿（写清标题、步骤，以及用户给的截止时间；用户没给时，默认当前时间 + 4 小时）。
- 有先后顺序的步骤，用 link_todos 建立前置关系。
- 每完成一步调用 update_step。
- 需要用户提供信息或做决定时，先调用 request_user，再提问。
- 完成后先自测（build、截图比对等），再调用 submit_for_review 并附上证据。禁止跳过验收直接宣称完成。
```

### 5.5 端到端示例：Codex 按 Figma 稿还原网页

| # | 触发方 | 发生了什么 | GeeGeeKing 里的样子 |
| --- | --- | --- | --- |
| 1 | UserPromptSubmit hook | 新建草稿柴堆 | 出现草稿木头 |
| 2 | 模型 → `begin_task` | 标题“还原 Figma 首页”，截止明天 18:00，写入 6 个步骤 | 燃烧中的柴堆，0/6 |
| 3 | 模型 → `link_todos` | Footer 依赖 Hero | Footer 显示为湿木头 |
| 4 | 模型 → `update_step` | 逐步勾掉已完成的步骤 | 进度 1/6 → 4/6，Hero 完成后 Footer 的引线被点燃 |
| 5 | 模型 → `request_user` | 请用户提供字体授权 | 柴堆显示 ✨，多出一根用户的子木头 |
| 6 | Stop hook | 状态为 `waiting_you`，属于合法停下，放行 | — |
| 7 | UserPromptSubmit hook | 用户回复后，火种子木头完成，柴堆恢复为 `doing` | 继续燃烧 |
| 8 | 模型 → `submit_for_review` | 附上构建结果、截图比对差异、页面 URL | 柴堆冒青烟，显示“验” |
| 9 | 用户 | 检查后点击柴堆确认 | 整堆依次浇灭，长出绿芽 |

---

## 6. UI 设计

### 6.1 设计原则

1. **常驻小窗不变形**：356×540 的置顶小窗只做视图 A（列表 + 缩进），复杂视图放到单独的“工作台”窗口。
2. **严格整数像素缩放**：所有新增精灵图沿用现有规范，以 1x 绘制、按 `--pixel-scale: 2` 放大，12 帧横向排列。
3. **用比喻表达语义**：关系和状态尽量用燃烧、湿木、引线、火种、青烟来表达，少用文字和传统 UI 控件。
4. **不懂层级也能用**：不建子任务时，界面和交互与现在完全一致。

### 6.2 视觉规范

**调色板**（沿用现有暖木配色，新增两种颜色）：

| 用途 | 色值 | 说明 |
| --- | --- | --- |
| 背景深木 | `#21191b` / `#1a1312` | 窗口背景（现有） |
| 描边深咖 | `#24110e` | 文字描边、像素外框（现有） |
| 主文字黄 | `#ffe94d` | 热血电玩黄标题（现有） |
| 暖光 | `#ffc073` / `#f5b969` | 高亮、悬浮（现有） |
| 火焰红 | `#d63b28` | 急死了、错误（现有） |
| 绿芽 | `#67c25a` / `#1f381c` | 完成（现有） |
| **湿木蓝灰** | `#5b7083`（新） | 被阻塞的湿木头、水滴 |
| **引线橙** | `#ff8a3d`（新） | 引线燃烧动画、前置关系连线 |
| **青烟灰** | `#c9c2b8`（新） | 待验收时的冒烟 |

**尺寸**（1x 帧尺寸 → 2x 显示尺寸）：

| 元素 | 1x 帧 | 2x 显示 | 说明 |
| --- | --- | --- | --- |
| 普通木头（现有） | 112×44 | 224×88 | 不变 |
| **柴堆** | 112×56 | 224×112 | 2-3 根木头交叉堆叠，火焰更高；底部留 12px 显示进度条 |
| **子木头（细柴）** | 104×22 | 208×44 | 半高，左缩进 16px，标题单行 |
| **火种图标** | 8×8 | 16×16 | 叠加在木头右上角 |
| **owner 头像** | 6×6 | 12×12 | C = Codex，A = Antigravity；用户自己的不显示 |
| 树状连接线 | 1px | 2px | `#6b4e41`，像素直角线（├ └） |

**需要新增的精灵图**：

| 文件 | 帧数 | 说明 |
| --- | --- | --- |
| `pile-{calm,urgent,critical,overdue,done}.png` | 12 | 柴堆的五种燃烧状态 |
| `twig-{calm,urgent,critical,overdue,watering,done}.png` | 12 | 细柴（可以先用现有素材纵向压缩成半高版本，再手工修边） |
| `blocked.png` / `twig-blocked.png` | 12 | 湿木头：没有火、偏蓝灰、周期性滴水 |
| `review.png` / `pile-review.png` | 12 | 余烬冒青烟 |
| `fuse.png` | 8（单次播放） | 引线从左向右烧过去的过渡动画 |
| `spark.png` | 6 | 火种闪烁 |

### 6.3 视图 A：列表 + 缩进（常驻小窗，第一期）

```
┌──────────────────────────────┐
│ [+ 新增]               📌  ☰ │
├──────────────────────────────┤
│ ▼ 🔥🔥 还原 Figma 首页   ⓒ 3/6│  ← 柴堆 224×112，ⓒ = Codex
│   ├─ ✓ 拉取设计规范           │  ← 细柴 208×44
│   ├─ ✓ 页面骨架               │
│   ├─ ✓ Header                 │
│   ├─ 🔥 Hero 区块     · 2h    │
│   ├─ 💧 Footer       湿       │  ← 被 Hero 阻塞
│   └─ ✨ 请提供字体授权 · 你    │  ← 火种（owner = me）
│ ▶ 🔥 周报               0/3   │  ← 折叠状态
│   🔥 交水电费          · 1d   │  ← 普通独立木头，和现在一样
└──────────────────────────────┘
```

**组件结构**：

```
WoodList
├─ WoodPile            // 柴堆：折叠状态、进度、聚合火势
│  └─ WoodTwig[]       // 细柴：缩进、树状连接线、阻塞 / 火种叠加层
└─ WoodTodo            // 现有的独立木头，基本不改
```

- 折叠状态保存在 `window-state.json`，以 `collapsed: string[]` 记录被折叠的柴堆。
- 柴堆**默认展开**最多 4 根子木头，超过时显示“还有 N 根…”，点击后全部展开。
- 已完成的子木头沉到柴堆底部，并降低不透明度到 0.6。

### 6.4 视图 B：篝火营地（第二期，视图 A 中的分组开关）

```
┌──────────────────────────────┐
│ ⛺ GeeGeeKing             2  │  ← 营地标题栏，可以折叠
│   ▶ 🔥🔥 还原 Figma 首页  3/6 │
│   ▶ 🔥 修复托盘图标      1/2  │
│ ⛺ AiEdu-frontend         1  │
│   ▶ 🔥 登录页重构        0/4  │
│ ⛺ 生活                   2  │
│     🔥 交水电费               │
│     🔥 买菜                   │
└──────────────────────────────┘
```

- 分组键优先级：`camp`（手动设置）> `source.cwd` 的目录名 > “生活”（未分组）。
- 营地之间按营地内最紧急任务的有效截止时间排序。

### 6.5 视图 C：时间轴 + 引线（工作台窗口，第三期）

```
  今天 12/24       明天 12/25        后天 12/26
────┼─────────────────┼─────────────────┼──────
    🪵设计稿 ══════💥══▶ 🪵开发 ═════▶ 🪵联调
                           ╲
                            ═════▶ 🪵写文档
```

- 在托盘菜单或标题栏 ☰ 中选择“打开工作台”，打开一个单独的 `workbench` 窗口（默认 960×600，不置顶）。
- 横轴是时间，可以按天或按周缩放；纵轴按柴堆或营地分行，木头按有效截止时间摆放。
- 前置关系画成像素引线：未点燃时是暗色虚线，前置任务完成后播放引线燃烧动画。

### 6.6 视图 D：自由画布（工作台中的另一个标签页，第四期）

- 可以自由拖动木头，位置保存在 `todo.canvas = {x, y}`（新增的可选字段）；
- 从木头右边缘拖出引线建立前置关系，把木头拖进柴堆就成为子任务，拖出来就拆开；
- 用 SVG 绘制连线，不引入大型画布库；
- 适合用来做规划，不替代常驻小窗。

### 6.7 交互

| 操作 | 小窗（视图 A） | 工作台（视图 C/D） |
| --- | --- | --- |
| 建子任务 | 右键 →“加一根柴”；或者在 QuickAdd 输入框里以 `>` 开头（`> Hero 区块 明天`），挂到当前选中的柴堆下 | 把木头拖进柴堆 |
| 批量拆解 | QuickAdd 粘贴多行文本：第一行是柴堆，其余行是子任务 | — |
| 移出柴堆 | 右键 →“拆出来” | 拖出柴堆 |
| 建前置关系 | 右键 →“等它烧完再点燃…”，然后从列表里选一个 | 从木头边缘拖出引线 |
| 折叠 / 展开 | 点击 ▶ / ▼；键盘方向键 → / ← | — |
| 确认验收 | 单击冒青烟的柴堆，弹出验收卡片（摘要 + 证据链接），选择“浇灭”或“打回” | 同左 |
| 完成柴堆 | 子任务没全部完成时单击柴堆，提示“还有 N 根没烧完，要一起浇灭吗？” | 同左 |

### 6.8 动效

| 场景 | 动效 |
| --- | --- |
| 引线点燃 | `fuse.png` 播放一次（约 0.6s），接着湿木头切换到 calm 或 urgent 并伴随一次闪光 |
| 整堆浇灭 | 子木头**从下往上依次**播放浇水动画，每根间隔 80ms，最后柴堆浇水并长芽 |
| 进入待验收 | 柴堆的火焰缩小，切换到冒青烟的循环动画 |
| AI 外部修改 | 发生变化的木头闪一下暖光描边（`#ffc073`，2 帧），同时弹出吐司“Codex 更新了 2 根木头 · 撤销” |
| 火种出现 | `spark.png` 从柴堆飞到新的子木头上（约 0.4s） |

### 6.9 与现有功能的联动

| 功能 | 调整 |
| --- | --- |
| 收起 / 历史面板 | 收起柴堆时，子任务一起收起；历史面板中的柴堆可以展开查看子任务 |
| 编辑栏（EditTodoBar） | 增加“所属柴堆”下拉框和“前置任务”多选；子任务的截止时间可以清空，表示继承 |
| 撤销吐司 | 级联操作（删除或浇灭整堆）作为一次撤销单元 |
| 系统通知 | 文案中带上柴堆名：“还原 Figma 首页 › Hero 区块 还剩 20 分钟” |
| 托盘 | 有处于 `review` 或 `waiting_you` 的任务时，托盘图标显示一个小火种角标 |

---

## 7. 工程结构调整

```
GeeGeeKing/
├─ Cargo.toml                 # [workspace] members = ["src-tauri", "crates/*"]
├─ crates/
│  ├─ core/                   # Store / Todo / TodoChange / 迁移 / 校验 / 聚合规则 / 数据路径
│  └─ mcp/                    # geegeeking-mcp：MCP Server + CLI
├─ src-tauri/                 # 依赖 core；新增 notify 文件监听
└─ src/
   ├─ components/
   │  ├─ WoodPile.tsx         # 新增
   │  ├─ WoodTwig.tsx         # 新增
   │  └─ WoodTodo.tsx
   └─ utils/
      ├─ tree.ts              # 新增：组装树形结构、有效截止时间、阻塞判断、排序
      └─ urgency.ts           # 扩展 blocked / review 状态
```

- 数据路径：`dirs::data_dir()/com.gegeeking.app/todos.json`，与 Tauri 的 `app_data_dir()` 一致；支持用环境变量 `GEEGEEKING_DATA_DIR` 覆盖，方便测试。
- MCP 可执行文件通过 `bundle.externalBin` 随安装包分发；App 中提供“复制 AI 接入配置”按钮，用 `current_exe()` 生成 Codex / Antigravity / Claude Code 的配置片段。

---

## 8. 里程碑与改动量

| 阶段 | 内容 | 预估 |
| --- | --- | --- |
| M1 | 数据模型 v2：core crate、迁移、校验、`TodoChange` 扩展、单元测试 | 1 天 |
| M2 | MCP Server + CLI + 文件监听实时刷新 | 1.5 天 |
| M3 | 视图 A：柴堆和细柴组件、折叠、进度、湿木头和火种叠加层、编辑栏扩展 | 2 天 |
| M4 | Codex hooks 脚本 + AGENTS.md 模板 + 打包分发与配置按钮 | 0.5-1 天 |
| M5 | 新增精灵图（柴堆、细柴、湿木、青烟、引线、火种） | 视美术投入而定 |
| M6（可选） | 视图 B 营地分组 | 1 天 |
| M7（可选） | 工作台窗口：视图 C 时间轴 / 视图 D 画布 | 4-7 天 |

---

## 9. 待确认问题（当前按建议值设计）

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| R-01 | 层级是否限制为两层？ | 限制为两层 |
| R-02 | 子任务能否不填截止时间、直接继承父任务？ | 可以 |
| R-03 | 子任务全部完成后，柴堆是自动浇灭，还是进入待验收？ | 进入待验收，由用户确认（与 AI 的流程统一） |
| R-04 | 前置关系在哪个阶段做？ | M1 / M3 先做数据和湿木头状态；连线视图放到 M7 |
| R-05 | 营地按 Codex 项目目录自动分组，还是手动设置？ | 自动分组，允许手动覆盖 |

---

## 10. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-24 | 创建初稿：关系模型、数据结构 v2、状态机、Tauri / MCP / Hooks 接口、UI 设计（四种视图、视觉规范、交互、动效）与里程碑 |
