# GeeGeeKing 任务层级与 AI 智能体接入设计（0.3.0 定稿）

更新日期：2026-12-25

文档状态：**已定稿（待开发）** — 全部 22 项设计决策已确认，作为 `0.3.0` 一次性完整交付。

---

## 0. 背景与范围收敛

GeeGeeKing `0.2.0` 中每条待办都是互相独立的一根木头（仅含名称与截止时间）。`0.3.0` 引入**两层父子任务（柴堆 + 细柴）**与 **Codex / Antigravity 智能体接入（MCP + Codex 用户级 Hooks）**，一次性完成存储升级、MCP 服务、桌面界面改造与接入配置。

### 已确认的范围边界

- **做**：两层父子包含关系、子任务无独立截止时间、AI 任务身份标识与待验收（`review`）机制、用户自建大任务免验收自动完成、2D 像素右键菜单、与普通木头等高（`224×88`）的折叠柴堆、子任务在所属大任务内部沉底、Rust MCP Server（`geegeeking-mcp.exe`，不含删除工具）、文件变更实时监听刷新、Codex 用户级 Hooks、App 内一键复制 Codex / Antigravity 接入配置。
- **不做**（明确移出 `0.3.0`）：任务间前置依赖连线（引线 / 湿木头 / DAG）、子任务独立截止时间、`UserPromptSubmit` 自动创建草稿木头、MCP 删除工具、Claude Code 适配、营地分组视图、独立工作台窗口（时间轴 / 自由画布）、旧版 `0.2.0` 双向格式兼容。

---

## 1. 任务层级与归属模型

### 1.1 两层结构（柴堆 ⊃ 细柴）

| 层级 | 比喻 | 说明 | 约束 |
| --- | --- | --- | --- |
| **一级任务** | 🪵 **独立木头** / 🔥 **柴堆** | 无子任务时为普通独立木头；有子任务时成为柴堆 | **必填截止时间** `deadline`；折叠态尺寸保持 `224×88` |
| **二级任务** | 🌿 **细柴** / ✨ **火种** | 挂在柴堆下的子步骤；若由 AI 交办给用户处理（`owner = "me"`），显示为火种 | **最多两层**（细柴不能再挂子任务）；**无独立截止时间** |

### 1.2 创建者归属（`owner`）与完成策略分流

任务通过 `owner` 明确区分「用户自建」与「AI 创建」：

| 归属 | `owner` 取值 | 木身视觉标识 | 子任务全部完成 / 点击完成时的行为 |
| --- | --- | --- | --- |
| **用户自建** | `"me"` | 原版暖木外观，无 AI 标签 | **无需验收**：独立木头单击直接浇水 `done`；自建柴堆在最后一根子任务完成时**自动整堆浇水 `done`** |
| **AI 创建** | `"codex"` / `"antigravity"` | 醒目像素铭牌角标（`CODEX` / `AGY`） | **必须经过待验收（`review`）**：AI 调用 `submit_for_review` 后进入 `review`（冒青烟 + `待验` 角标），AI 无法直接标为 `done`；由用户点击确认后才浇水 `done`（也可打回继续 `doing`） |

---

## 2. 数据结构 v2（`0.3.0`）

### 2.1 存储文件结构

`%APPDATA%\com.gegeeking.app\todos.json` 采用 v2 顶层对象（读取时若遇到本机旧版裸数组，单向自动迁移为 v2 并备份 `todos.v1.bak`，不做旧客户端反向兼容）：

```jsonc
{
  "version": 2,
  "todos": [
    {
      "id": "task-1",
      "title": "还原 Figma 首页",
      "deadline": 1766658600000,       // 一级任务必填（毫秒时间戳）
      "completed": false,
      "completedAt": null,
      "dismissed": false,
      "parentId": null,
      "status": "doing",               // doing | waiting_you | review | done
      "owner": "codex",                // "me" | "codex" | "antigravity"
      "order": 0,
      "source": {
        "agent": "codex",
        "sessionId": "019b...",
        "cwd": "E:\\GeeGeeKing"
      },
      "review": {                      // AI 调用 submit_for_review 时写入
        "summary": "已完成首页 6 个区块并通过构建与视觉比对",
        "evidence": "npm run build 通过；http://localhost:5173 截图比对完成"
      },
      "createdAt": 1766630000000
    },
    {
      "id": "task-1-step-1",
      "title": "拉取设计规范与配色变量",
      "deadline": null,                // 子任务固定无截止时间
      "completed": true,
      "completedAt": 1766631800000,
      "dismissed": false,
      "parentId": "task-1",
      "status": "done",
      "owner": "codex",
      "order": 0
    },
    {
      "id": "task-1-ask-1",
      "title": "请提供品牌字体授权文件",
      "deadline": null,
      "completed": false,
      "dismissed": false,
      "parentId": "task-1",
      "status": "doing",
      "owner": "me",                   // AI 递给用户的火种（在 AI 柴堆下但归属用户）
      "order": 1
    }
  ]
}
```

### 2.2 Rust 核心类型（`crates/core`）

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoStore {
    pub version: u32, // 固定为 2
    pub todos: Vec<Todo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub title: String,
    /// 一级任务必须为 Some(ts)，二级子任务固定为 None
    #[serde(default)]
    pub deadline: Option<u64>,
    pub completed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<u64>,
    #[serde(default)]
    pub dismissed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default = "default_status")]
    pub status: TodoStatus,
    #[serde(default = "default_owner")]
    pub owner: String, // "me" | "codex" | "antigravity"
    #[serde(default)]
    pub order: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<TaskSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<ReviewSubmission>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus {
    Doing,
    WaitingYou,
    Review,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSource {
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSubmission {
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
}
```

### 2.3 写入校验与级联规则

| 规则 | 具体行为 |
| --- | --- |
| **最多两层** | `parent_id` 指向的目标本身必须 `parent_id == None`；已拥有子任务的任务不能被设为其他任务的子任务 |
| **截止时间约束** | 一级任务 `deadline` 必须为 `Some(ts)`（新建或修改截止时间时要求 `ts > now`）；子任务 `deadline` 强制存为 `None` |
| **拆出为独立木头** | 子任务执行 `DetachChild`（拆出来）时，`parent_id` 置为 `None`，并继承原父任务的 `deadline` 作为自身截止时间 |
| **自建柴堆自动完成** | `owner == "me"` 的父任务下，当最后一个未完成子任务变为 `Done` 时，父任务同步置为 `Done`（记录 `completed_at`）；若之后有子任务被 `Uncomplete` 或新增子任务，父任务自动恢复为 `Doing` |
| **AI 任务验收门禁** | `owner != "me"` 的一级任务由 AI 调用 `SubmitForReview` 时，所有非 `owner == "me"` 的子步骤必须已完成且 `summary` 非空，否则拒绝进入 `Review`；只有前端用户触发确认完成时才转为 `Done` |
| **级联删除 / 收起 / 恢复** | 对父任务执行 `Delete`、`Dismiss`、`Restore` 时，连同其下全部子任务一并删除、收起或恢复 |

### 2.4 `TodoChange` 操作枚举

```rust
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TodoChange {
    Add {
        id: String,
        title: String,
        deadline: u64,
        #[serde(default)]
        owner: Option<String>,
        #[serde(default)]
        source: Option<TaskSource>,
        #[serde(default)]
        children: Vec<NewChildSpec>,
    },
    AddChild {
        id: String,
        parent_id: String,
        title: String,
        #[serde(default)]
        owner: Option<String>,
    },
    Edit {
        id: String,
        title: String,
        /// 一级任务传 Some(deadline)，子任务编辑名称时传 None
        #[serde(default)]
        deadline: Option<u64>,
    },
    DetachChild {
        id: String,
    },
    Complete {
        id: String,
        /// 父柴堆点击强制整堆浇灭时设为 true，连同未完成子任务一并完成
        #[serde(default)]
        cascade: bool,
    },
    Uncomplete {
        id: String,
    },
    RequestUser {
        parent_id: String,
        child_id: String,
        title: String,
    },
    SubmitForReview {
        id: String,
        summary: String,
        #[serde(default)]
        evidence: Option<String>,
    },
    RejectReview {
        id: String,
    },
    Dismiss {
        id: String,
    },
    Restore {
        id: String,
    },
    DismissMany {
        ids: Vec<String>,
    },
    RestoreMany {
        ids: Vec<String>,
    },
    Delete {
        id: String,
    },
}
```

---

## 3. 状态机与排序规则

### 3.1 状态流转

```mermaid
stateDiagram-v2
    [*] --> doing : 新建 / AI begin_task
    doing --> waiting_you : AI request_user（生成归属用户的火种子任务）
    waiting_you --> doing : 火种子任务完成 / 用户继续对话
    doing --> review : AI submit_for_review（仅 owner != me）
    review --> doing : 用户打回重做
    review --> done : 用户点击验收确认（播放浇水）
    doing --> done : 用户点击完成 / 自建柴堆子任务全部完成
    done --> doing : 撤销完成 / 重燃
```

### 3.2 显示状态 `WoodState`

| 优先级 | `WoodState` | 条件 | 精灵图 | 角标 |
| --- | --- | --- | --- | --- |
| 1 | `watering` | 正在播放浇水动画 | `watering.png` | — |
| 2 | `done` | `completed == true` | `done.png` | `DONE` |
| 3 | `review` | `status == "review"`（AI 待验收） | `review.png`（余烬冒青烟，由现有素材派生占位） | `待验` |
| 4 | `overdue` | `deadline <= now` | `overdue.png` | `G了` |
| 5 | `critical` | 剩余 `<= 2h` | `critical.png` | `GG!` |
| 6 | `urgent` | 剩余 `<= 24h` | `urgent.png` | `G` |
| 7 | `calm` | 其余未完成 | `calm.png` | — |

- `waiting_you` 时木头按截止时间正常燃烧，额外在木身右上叠加闪烁的 `✨ 待你` 提示标。
- 子任务（细柴）本身无截止时间：未完成时复用父任务的燃烧火势（或柔和燃烧态 `twig-*`），完成后显示 `twig-done.png`。

### 3.3 排序规则（严格局部沉底）

1. **一级列表排序**：
   - 未落定完成的木头/柴堆在前，按 `deadline` 升序排列；
   - 已落定完成的木头/柴堆（当日绿芽）沉到一级列表底部。
2. **柴堆内部子任务排序**：
   - **子任务永远跟随所属柴堆渲染，绝不跳到全局列表底部**；
   - 在同一个柴堆内部：未完成的细柴在前（`owner == "me"` 的火种置顶，其余按 `order` 升序），**已完成的细柴沉到该柴堆子列表的底部**并降低不透明度至 `0.6`。
3. **系统到期提醒**：
   - 仅针对未完成且未进入 `review` 的一级任务按 `deadline`（20 分钟阈值）触发通知，避免子任务重复轰炸。

---

## 4. AI 智能体接入设计（Codex + Antigravity）

### 4.1 架构与进程通信

```mermaid
flowchart LR
    A["Codex / Antigravity"] -- "stdio JSON-RPC" --> M["geegeeking-mcp.exe"]
    H["~/.codex/hooks.json (Stop / UserPromptSubmit)"] -- "CLI 子命令" --> M
    M -- "共用文件锁读写" --> F[("%APPDATA%/com.gegeeking.app/todos.json")]
    F -- "notify 目录监听 (防抖 150ms)" --> G["GeeGeeKing 桌面端"]
    G -- "emit geegeeking://todos-changed" --> UI["前端静默刷新 + 提醒线程 wake"]
```

### 4.2 默认截止时间规则（AI 未显式传入截止时间时）

按本机当前时间 `now` 自动计算：

- 若 `now < 当天 18:30:00` → 默认截止时间为 **当天 `18:30:00`**；
- 若 `now >= 当天 18:30:00` → 默认截止时间为 **当天 `24:00:00`**（即本机次日 `00:00:00.000` 时间戳）。

### 4.3 MCP 工具清单（不暴露删除工具）

**绝不向 MCP 暴露 `delete_todo`**，防止任何误删或提示词注入清空记录。所有返回值均附带当前本机时间 `now`（ISO 8601）。

| 工具名 | 参数 | 作用 |
| --- | --- | --- |
| `list_todos` | `filter?: "active" \| "review" \| "completed" \| "all"` | 返回树形待办列表（含子任务进度、归属 `owner`、状态与剩余时间） |
| `find_todos` | `query: string` | 按标题模糊查找一级或二级任务 |
| `begin_task` | `title`, `steps?: string[]`, `deadline?: string`, `in_minutes?: number`, `agent?: "codex" \| "antigravity"`, `session_id?`, `cwd?` | **模型主动调用**：创建一根归属 AI 的任务（带步骤时自动成为柴堆），未传时间时套用 `18:30 / 24:00` 默认规则 |
| `add_todo` | `title`, `parent_id?`, `deadline?`, `in_minutes?`, `owner?` | 通用新增待办或给已有柴堆追加细柴 |
| `edit_todo` | `id`, `title?`, `deadline?`, `in_minutes?` | 修改标题或为一级任务续柴延期 |
| `update_step` | `id`, `completed: boolean` | 勾选完成或重燃某个子步骤（细柴） |
| `complete_todo` | `id` | 完成用户归属（`owner == "me"`）的待办；若目标是 AI 一级任务则拒绝并提示调用 `submit_for_review` |
| `request_user` | `task_id`, `title` | 在 AI 任务下新增一根归属用户（`owner = "me"`）的火种子任务，并将 AI 任务置为 `waiting_you` |
| `submit_for_review` | `task_id`, `summary`, `evidence?` | 校验所有 AI 子步骤均已完成且 `summary` 非空后，将 AI 任务推入 `review`（待验收） |
| `dismiss_todo` | `id` | 将木头收起至历史抽屉（可恢复，不销毁数据） |

### 4.4 Codex 用户级生命周期 Hooks（`~/.codex/hooks.json`）

不自动创建草稿木头（普通问答零噪音），仅在模型主动调用 `begin_task` 建单后提供确定性状态闭环：

1. **`UserPromptSubmit`（恢复等待态）**：
   - 读取 stdin 中的 `session_id`（及 `cwd`），调用 `geegeeking-mcp hook user-prompt`；
   - 若该会话下存在 `status == "waiting_you"` 的 AI 任务，自动将其下未完成的 `owner == "me"` 火种子任务标为已完成，并将主任务恢复为 `doing`；若无任务则直接退出 `0`。
2. **`Stop`（防漏收尾拦截）**：
   - 调用 `geegeeking-mcp hook stop`；
   - 若当前 `session_id` 下没有任务，或任务已处于 `review` / `waiting_you` / `done` → 退出 `0` 放行；
   - 若存在 `status == "doing"` 的任务且 `stop_hook_active == false` → **退出码 `2`** 写入 `stderr` 拦截：“GeeGeeKing 任务「…」仍在进行中。若已完成请调用 `submit_for_review` 提交摘要与证据；若需用户配合请调用 `request_user`。”
   - 若 `stop_hook_active == true`（已拦截过一次仍停下）→ 自动将该任务转为 `waiting_you` 并退出 `0`，杜绝死循环。

### 4.5 智能体全局规约模板（Codex `~/.codex/AGENTS.md` & Antigravity 规则）

```md
## GeeGeeKing 待办协同规约
- 当接到需要执行多步编码、设计还原、排查或构建的任务时，主动调用 `begin_task` 建立任务与子步骤（用户明确给出截止时间时传入 `deadline`，未给出时省略以使用默认 18:30 / 24:00 规则）。只是回答简单提问时不要建单。
- 每完成一个子步骤立即调用 `update_step` 更新进度。
- 需要用户补充信息、授权或拍板时，先调用 `request_user` 记录待用户处理事项，再向用户提问。
- 任务做完并完成自测后，必须调用 `submit_for_review` 提交完成摘要与验证证据，由用户在 GeeGeeKing 中点击验收浇灭。
```

### 4.6 App 内「复制 AI 接入配置」

在系统托盘菜单与主界面提供「复制 AI 接入配置」入口，基于 `std::env::current_exe()` 自动定位同目录下的 `geegeeking-mcp.exe`，提供一键复制：

- **Codex 配置**：`~/.codex/config.toml` 的 `[mcp_servers.geegeeking]` 片段 + `~/.codex/hooks.json` 片段 + `AGENTS.md` 规约片段；
- **Antigravity 配置**：`mcp_config.json` 的 `mcpServers.geegeeking` JSON 片段 + 全局规则片段。

---

## 5. UI 与交互设计（常驻小窗 `356×540`）

### 5.1 视觉约束与尺寸

1. **折叠态与普通木头严格等高（`224×88`）**：
   - 不增加折叠柴堆高度，确保默认窗口仍能舒适完整显示三根一级木头；
   - 柴堆与普通独立木头的视觉区分：卡片底部渲染 4px 像素叠木底座阴影、左侧展开箭头 `▼ / ▶`、右侧进度胶囊（如 `3/5`）。
2. **AI 任务醒目区分**：
   - `owner == "codex"` 显示像素青蓝铭牌 `CODEX`；`owner == "antigravity"` 显示像素紫金铭牌 `AGY`；
   - `owner == "me"` 不显示铭牌，与现有木头一致。
3. **细柴（子任务，`208×44`）**：
   - 位于展开的柴堆下方，左缩进 `16px`，带 `2px` 暖木像素树枝连接线（`├─` / `└─`）；
   - 半高 `44px`，单行显示标题（无截止时间行）；若为 AI 交办用户的火种（`owner == "me"` 且父任务归属 AI），左侧显示闪烁 `✨` 并高亮描边；
   - 已完成的细柴沉在该柴堆子列表最底部，不透明度 `0.6`。
4. **占位派生精灵图策略**：
   - 先基于 `wood-v4` 现有 12 帧雪碧图生成/裁切半高细柴图与 `review.png`（余烬青烟色相偏移），保证严格 `2x` 整数像素渲染不糊边，后续可随时无缝替换精修美术资源。

### 5.2 列表布局示意

```
┌──────────────────────────────────┐
│ 待办木堆      [+ 添柴] [历史] [置顶] │
├──────────────────────────────────┤
│ ▼ [CODEX] 🔥🔥 还原 Figma 首页 3/5│  ← 柴堆（224×88 + 叠木底影）
│   ├─ ✨ 请提供品牌字体授权         │  ← 火种（归属你的子事项，排最前）
│   ├─ 🔥 Hero 与响应式区块          │  ← 进行中细柴（208×44，无截止时间）
│   ├─ ✓ 拉取设计规范         (淡化) │  ← 已完成细柴：仅沉在当前柴堆底部
│   ├─ ✓ 页面骨架             (淡化) │
│   └─ ✓ Header 导航          (淡化) │
│ ▶ 🔥 发周报与报销             1/2 │  ← 自建柴堆（折叠态，与普通木头等高）
│   [AGY] 💨 接口联调自测      [待验]│  ← AI 待验收木头（单击查看摘要并浇灭）
│   🔥 交水电费         18:30 · 剩2h│  ← 普通自建独立木头
└──────────────────────────────────┘
```

### 5.3 2D 像素风右键菜单

右键任意木头或细柴，弹出像素边框浮层菜单（替代原“右键直接进入编辑”，侧边 `✎` 按钮仍保留）：

- **右键一级木头 / 柴堆**：
  - `✎ 编辑 / 续柴延期`
  - `+ 加一根柴`（就地展开子任务输入框，回车连续添加细柴）
  - `✓ 查看验收并浇灭` / `↩ 打回继续做`（仅当处于 `review` 待验收态时显示）
  - `× 收起木头`（柴堆连同子任务一起收起，可撤销）
- **右键二级子任务（细柴）**：
  - `✎ 修改名称`
  - `↗ 拆成独立木头`（自动继承父任务截止时间）
  - `✓ 完成 / 重燃`
  - `× 移除此细柴`（可撤销）

### 5.4 AI 待验收确认交互

- 单击处于 `review`（冒青烟 / `待验`）的 AI 木头或柴堆时，在木头上方展开像素验收卡片：
  - 展示智能体来源（如 `CODEX · E:\GeeGeeKing`）、完成摘要 `summary` 与验证证据 `evidence`；
  - 两个主按钮：**「浇灭完成」**（触发浇水动画 → `done`）与 **「打回重做」**（状态退回 `doing`）。

---

## 6. 工程结构与交付划分

```
GeeGeeKing/
├─ Cargo.toml                     # Cargo workspace: ["crates/core", "crates/mcp", "src-tauri"]
├─ crates/
│  ├─ core/                       # geegeeking-core：Store v2、校验、级联、默认 18:30/24:00 规则、路径与文件锁
│  └─ mcp/                        # geegeeking-mcp：rmcp stdio MCP Server + CLI + Codex hook 子命令
├─ src-tauri/                     # Tauri 主程序：接入 core、notify 文件监听实时刷新、externalBin 打包、复制配置命令
└─ src/
   ├─ components/
   │  ├─ WoodTodo.tsx             # 支持柴堆叠影、折叠箭头、进度标、AI 铭牌、待验收态
   │  ├─ WoodTwig.tsx             # 新增：半高细柴子任务卡片
   │  ├─ InlineTwigInput.tsx      # 新增：柴堆下快捷加柴输入行
   │  ├─ PixelContextMenu.tsx     # 新增：2D 像素右键菜单
   │  ├─ ReviewCard.tsx           # 新增：AI 待验收摘要确认卡
   │  └─ AiConfigModal.tsx        # 新增：Codex / Antigravity 接入配置一键复制面板
   └─ utils/
      ├─ tree.ts                  # 新增：父子分组、局部沉底排序与进度统计
      └─ urgency.ts               # 扩展 review 状态与 v2 TodoItem 类型
```

### 一次性开发步骤（合并为 `0.3.0` 统一交付）

1. **M1 存储与核心库**：搭建 Cargo workspace 与 `geegeeking-core`，实现 v2 数据结构、两层与无截止时间子任务校验、自建柴堆自动完成、AI 验收门禁、级联操作及完整 Rust 单元测试。
2. **M2 MCP + Hooks + 实时同步**：基于 `rmcp` 实现 `geegeeking-mcp.exe`（MCP 工具集 + CLI + `hook user-prompt/stop` + `18:30/24:00` 默认时间），并在 Tauri 端接入 `notify` 目录监听推送 `geegeeking://todos-changed` 事件。
3. **M3 桌面端 UI 改造**：生成占位派生精灵图，实现等高柴堆、细柴局部沉底列表、AI 铭牌、待验收确认卡、就地加柴、2D 像素右键菜单以及历史面板父子联动。
4. **M4 分发与一键配置**：配置 Tauri sidecar（`externalBin`）与 GitHub Actions 构建流水线，加入「复制 AI 接入配置」面板，版本号同步升至 `0.3.0`。

---

## 7. 已确认决策归档（22 项全量记录）

| # | 决策项 | 最终结论 |
| --- | --- | --- |
| 1 | 层级深度 | 最多两层（大任务 ⊃ 子任务） |
| 2 | 子任务截止时间 | 不用填 |
| 3 | 大任务完成与验收 | 界面清晰区分 AI 创建与自建；AI 任务需经“待验收”由用户确认，自建大任务免验收自动完成 |
| 4 | 子任务时间冲突 | 子任务固定无截止时间，不存在冲突 |
| 5 | 删除大任务行为 | 连同其下所有子任务一并删除 |
| 6 | 任务前置关联连线 | **取消**，不做前置阻塞、引线与湿木头 |
| 7 | 旧版格式兼容 | 无需兼容旧版 `0.2.0` 客户端 |
| 8 | 交付节奏 | M1–M4 一次性全部做完统一发 `0.3.0` |
| 9 | AI 时间入参 | 先简单做（ISO 8601 / `in_minutes` + 默认时间规则） |
| 10 | AI 删除权限 | **不向 MCP 暴露删除工具** |
| 11 | 支持智能体 | **Codex + Antigravity**（不考虑 Claude Code） |
| 12 | 建单触发方式 | **模型主动调用**，不在每次发消息时自动生成草稿木头 |
| 13 | AI 默认截止时间 | `18:30` 前新增默认当天 `18:30`，否则默认当天 `24:00`（次日 `00:00`） |
| 14 | Codex Hooks 范围 | 用户级（`~/.codex/hooks.json`，全局生效） |
| 15 | 新增精灵图来源 | 先用现有素材派生/滤镜占位，不阻塞功能开发 |
| 16 | 折叠柴堆高度 | 与普通木头等高（`224×88`），加叠木底影与角标 |
| 17 | 右键操作方式 | 改为 2D 像素风右键菜单 |
| 18 | 子任务默认展示 | 默认展开；已完成子任务**仅沉到所属大任务内部的底部**并淡化，绝不跳到全局底部 |
| 19 | AI 配置接入方式 | App 内提供“复制 AI 接入配置”按钮供粘贴 |
| 20 | 营地分组视图 | 先不做 |
| 21 | 工作台时间轴/画布 | 先不做 |
| 22 | Git 提交身份与文档 | 统一使用 `BigThree33` 身份，定稿同步写入 `PRD.md` 与设计文档 |
