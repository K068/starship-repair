# 工程实现说明（`src/`）

本文档说明《星际破船抢修队（错位视野）》的 Monorepo 工程架构、120 秒四幕剧状态机、Socket.IO 双向契约、防剧透视图裁剪、断线重连与 AI 兜底设计。

---

## 一、 技术栈与模块清单

| 包 / 应用 | 路径 | 技术栈 | 核心职责 |
| :--- | :--- | :--- | :--- |
| `@starship/shared` | `packages/shared/` | TypeScript | 前后端唯一类型与 Socket.IO 事件契约（禁止服务端魔法字符串） |
| `server` | `apps/server/` | Node.js 20+ + Fastify + Socket.IO + OpenAI SDK | 纯内存权威房间与游戏状态机、机器人补位、AI 战报、单端口静态托管 |
| `web` | `apps/web/` | Vite 6 + React 19 + TypeScript + Tailwind CSS v4 | 3 端非对称 H5 客户端（支持多标签页联机自测与 Web Audio 提示音） |

### 服务端核心源文件职责

| 文件 | 核心职责 |
| :--- | :--- |
| [`index.ts`](apps/server/src/index.ts) | Fastify + Socket.IO 启动入口、`GET /health`、按角色定向 `emitSfx`、内置静态资源托管 |
| [`roomManager.ts`](apps/server/src/roomManager.ts) | 内存 `Map` 房间管理、随机/自选/互换角色、`clientId` 断线重连、增删 AI、`buildClientView` 视图裁剪 |
| [`ruleGenerator.ts`](apps/server/src/ruleGenerator.ts) | 每局生成 8 个随机物理控件 + 9 条 3 分舱动态规则（含 3 条条件分支）、第 2 幕洗牌、第 3 幕假手册劫持、盲调数值生成 |
| [`gameEngine.ts`](apps/server/src/gameEngine.ts) | 500ms Tick 四幕剧状态机、双线并发故障、盲调校准、雷达去噪/稳压、手册手摇发电、连击超频、3 次同步泄压/曲速点火 |
| [`botSimulator.ts`](apps/server/src/botSimulator.ts) | 1~2 人开黑时的 AI 机器人行为模拟（A 报特征与盲调方向、C 查分支与摇电、B 操作带 15% 喜剧失误与恢复） |
| [`aiService.ts`](apps/server/src/aiService.ts) | OpenAI 兼容协议生成局末 JSON 毒舌战报，严格 4000ms 超时与无 Key 自动降级本地模板 |

---

## 二、 系统架构图

```mermaid
flowchart LR
    subgraph Clients["3 端 H5 客户端 (React + Socket.IO Client)"]
        A["A · 监控雷达员"]
        B["B · 疯狂操作手"]
        C["C · 残缺手册员"]
    end

    subgraph Server["Node.js 权威服务端 (Fastify + Socket.IO)"]
        RM["RoomManager (内存 Map + buildClientView 视图裁剪)"]
        GE["GameEngine (500ms Tick 四幕剧状态机)"]
        RG["RuleGenerator (动态 8 控件 / 9 规则 / 盲调生成)"]
        BOT["BotSimulator (AI 补位代理)"]
        AI["AIService (OpenAI SDK + 4s 超时兜底)"]
    end

    LLM["国内大模型 API (DeepSeek / Qwen / 豆包)"]

    A <-->|"Socket.IO (差异化视图)"| RM
    B <-->|"Socket.IO (差异化视图)"| RM
    C <-->|"Socket.IO (差异化视图)"| RM
    RM <--> GE
    GE --> RG
    GE <--> BOT
    GE -->|"对局结束异步触发"| AI
    AI -->|"4000ms AbortController"| LLM
```

---

## 三、 120 秒「四幕剧」状态机设计

### 状态流转图

```mermaid
stateDiagram-v2
    [*] --> LOBBY: "room:create / room:join"
    LOBBY --> LOBBY: "选角色 / 增删AI / 切换准备"
    LOBBY --> PLAYING: "room:start_game (满3人且全员准备)"

    state PLAYING {
        [*] --> Act1_0_25s: "单步故障 (14s)"
        Act1_0_25s --> Act2_25_60s: "25s 进入小行星带 (2步故障 + 盲调 + 捣乱)"
        Act2_25_60s --> Act3_60_95s: "60s 进入信任危机 (假手册 + 雷达雪花 + 双并发)"
        Act3_60_95s --> Act4_95_120s: "95s 曲速冲刺 (3步连环 + 双并发)"
    }

    PLAYING --> SYNC_RELEASE: "53s / 88s / 113s / 第4幕解完3步"
    SYNC_RELEASE --> PLAYING: "同步泄压 #1 / #2 结算后继续"
    PLAYING --> RESULT: "shipHealth <= 0 或 120s 超时"
    SYNC_RELEASE --> RESULT: "终极曲速点火成功(VICTORY) / 失败(EXPLOSION)"
    RESULT --> LOBBY: "room:rematch (强制轮岗)"
```

### 四幕剧节奏与机制明细

| 幕次 | 时间段 | 故障与玩法机制 | 捣乱事件与特殊互动 | 幕末高潮 |
| :--- | :--- | :--- | :--- | :--- |
| **第 1 幕 · 点火磨合** | `0s – 25s` | 1 步单发故障（限时 `14s`，超时 `-20` 血） | 错按 `-25` 电力、`-5` 血；电力 `< 30` 触发 C 黑屏 3s（可手摇发电提前恢复） | 平滑切入第 2 幕 |
| **第 2 幕 · 小行星带** | `25s – 60s` | 2 步故障（含条件分支，限时 `16s`）；`40s` 触发**双人盲调校准** | `33s` 随机触发 AI 捣乱：`SHUFFLE_PANEL`（洗牌）/`DOUBLE_POWER_COST`（耗电翻倍）/`RADAR_GLITCH`（雷达雪花） | `53s` **同步泄压 #1**（7s 窗口全员同按 `1.5s`，超时 `-20` 血） |
| **第 3 幕 · 信任危机** | `60s – 95s` | 2 步复合故障；`72s` 起开放**最多 2 个故障并发**；`76s` 触发第 2 次盲调 | `62s` 暗中篡改 1 条手册（**仅 A 收到绝密警报，C/B 不知情**）；`68s` 必出雷达雪花 | `88s` **同步泄压 #2**（7s 窗口全员同按 `1.5s`，超时 `-25` 血） |
| **第 4 幕 · 曲速跃迁** | `95s – 120s` | 3 步极限连环抢修（限时 `18s`，超时 `-25` 血）+ 双并发压力 | 连击每满 3 次触发**超频（Overclock）**：`+8` 血、`+15` 电力、同步按住时间 `-0.2s`（最低 `1.0s`） | 解完第 4 幕 3 步或 `113s` 进入**终极曲速点火**（同按 `2.0s` 胜利） |

---

## 四、 Socket.IO 交互时序与事件契约

### 典型对局交互时序

```mermaid
sequenceDiagram
    participant A as "雷达员 A"
    participant B as "操作手 B"
    participant C as "手册员 C"
    participant S as "Server (RoomManager + GameEngine)"

    A->>S: "room:create (preferredRole?)"
    S-->>A: "room:joined + game:state_update"
    B->>S: "room:join + room:select_role"
    C->>S: "room:join + room:toggle_ready"
    A->>S: "room:start_game"
    S-->>A: "game:state_update (仅含 activeCrises, 无 ruleNumber)"
    S-->>B: "game:state_update (仅含 8 个 panelControls)"
    S-->>C: "game:state_update (仅含 9 条 manualRules)"

    loop "500ms Tick 抢修循环"
        A-->>C: "口述：分舱 + 图标 + 波纹颜色 + 仪表"
        C-->>B: "口述：查表结果（含条件分支反问）"
        B->>S: "game:operate_control (controlId, actionType)"
        S-->>A: "game:state_update + game:sfx_trigger"
        S-->>B: "game:state_update + game:sfx_trigger"
        S-->>C: "game:state_update + game:sfx_trigger"
    end

    Note over S: "53s / 88s / 终极点火触发 SYNC_RELEASE"
    A->>S: "game:sync_hold_start"
    B->>S: "game:sync_hold_start"
    C->>S: "game:sync_hold_start"
    S-->>A: "game:state_update (RESULT) -> 异步生成 AI 战报"
```

### 全量事件契约（定义于 [`events.ts`](packages/shared/src/events.ts)）

| 方向 | 事件常量 | 核心 Payload | 说明 |
| :--- | :--- | :--- | :--- |
| C → S | `room:create` | `{ clientId, playerName, preferredRole? }` | 建房；未传角色时随机分配 |
| C → S | `room:join` | `{ roomId, clientId, playerName, preferredRole? }` | 加房或同 `clientId` 无缝断线重连 |
| C → S | `room:select_role` | `{ roomId, clientId, role: PlayerRole \| 'random' }` | 大厅内自由切换角色，或与 AI 机器人互换 |
| C → S | `room:toggle_ready` | `{ roomId, clientId }` | 切换大厅准备状态 |
| C → S | `room:add_bot` / `room:remove_bot` | `{ roomId, clientId }` | 房主在大厅增删 AI 机器人补位 |
| C → S | `room:start_game` | `{ roomId, clientId }` | 房主在满 3 人且全员准备后开局 |
| C → S | `room:rematch` | `{ roomId, clientId, rotateRoles? }` | 结算后一键重开并强制轮岗 |
| C → S | `game:operate_control` | `{ roomId, clientId, controlId, actionType }` | B 端操作 8 个物理控件（匹配最早超时优先级故障） |
| C → S | `game:radar_denoise` | `{ roomId, clientId }` | A 端点击消除雷达雪花干扰（`-25/次`） |
| C → S | `game:radar_stabilize` | `{ roomId, clientId }` | A 端释放紧急稳压（耗电 `20%`，冷却 `15s`，全故障 `+4s`） |
| C → S | `game:manual_crank` | `{ roomId, clientId }` | C 端停电黑屏时手摇发电（`-600ms` 黑屏，`+4%` 电力） |
| C → S | `game:calibrate_adjust` | `{ roomId, clientId, delta }` | B 端盲调曲速压力数值（`[-15, 15]`） |
| C → S | `game:sync_hold_start` / `end` | `{ roomId, clientId }` | 同步泄压与终极曲速点火长按状态 |
| S → C | `room:joined` | `{ roomId, playerId }` | 确认进房/重连成功 |
| S → C | `game:state_update` | `{ state: ClientRoomView }` | 服务端按角色裁剪后的实时状态视图 |
| S → C | `game:sfx_trigger` | `{ type, message? }` | 音效、手机震动及机器人/密报弹幕提示 |
| S → C | `game:error` | `{ code, message }` | 业务校验错误码与可读提示 |

---

## 五、 关键架构决策说明

### 1. 网络层防剧透视图裁剪（`buildClientView`）

所有防偷看隔离都在服务端推送前完成，客户端收到的 JSON 中**不存在不属于自己视野的字段**：

| 字段 | 雷达员 A | 操作手 B | 手册员 C |
| :--- | :--- | :--- | :--- |
| `activeCrises`（故障列表与盲调真值） | ✅ 可见（**无 `ruleNumber`**） | ❌ 空数组 | ❌ 空数组 |
| `panelControls`（8 个实体开关） | ❌ 空数组 | ✅ 可见（按 `position` 排序） | ❌ 空数组 |
| `operatorCalibration`（盲调进度/是否入区） | ❌ `null` | ✅ 可见（**无目标值与指针值**） | ❌ `null` |
| `manualRules`（9 条分舱规则） | ❌ 空数组 | ❌ 空数组 | ✅ 可见（第 3 幕假规则无 `isCorrupted` 标记） |
| `radarAlerts`（第 3 幕绝密警报） | ✅ 可见 | ❌ 空数组 | ❌ 空数组 |
| `activeDisrupt`（当类型为 `FAKE_MANUAL_RULE`） | ✅ 可见 | ❌ `null`（防剧透） | ❌ `null`（防剧透） |

### 2. 基于 `clientId` 的无缝断线重连

- 每个浏览器标签页通过 `sessionStorage` 维护独立的 `clientId`。
- 玩家断线时，[`RoomManager.handleDisconnect`](apps/server/src/roomManager.ts) 仅标记 `isConnected = false` 并清空 `socketId`，保留角色、对局统计与房间席位；刷新重连携带相同 `clientId` 发送 `room:join` 即可原位恢复视野与操作权限。

### 3. LLM 塑料友谊战报与 4 秒硬超时兜底

- [`aiService.ts`](apps/server/src/aiService.ts) 在进入 `RESULT` 阶段瞬间异步触发，先以 `reportStatus: 'pending'` 立即推送结算页，不阻塞玩家查看胜负。
- 使用 `OpenAI` Node SDK 请求模型返回严格 JSON（`headline`、`shipFate`、`awards`），同时通过 `AbortController` + `Promise.race` 施加 **4000ms 硬超时**：任意网络故障、超时、JSON 校验失败或未配置 `LLM_API_KEY`，都会在毫秒级无缝切换为 `buildFallbackReport()`（依据 `blackoutsCaused`、`wrongOps`、`correctOps`、`syncDelayAvgMs` 颁发趣味称号），保证 100% 可用。

---

## 六、 本地构建与验证

```bash
# 全量类型检查
pnpm typecheck

# 编译 shared + server + web
pnpm build

# 自动化端到端全玩法模拟（3 真人客户端，12x 倍速）
pnpm --filter server sim

# 角色随机/切换 + AI 机器人补位 + 4 秒 LLM 超时兜底测试
pnpm --filter server test:r3
```
