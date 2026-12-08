# 错位视野 · 星际破船抢修队

> 3 人同局的非对称信息协同派对游戏。**每人手机界面完全不同**，谁也看不到全貌，只能靠嘴吼。
>
> A 只出符号、C 只出规则、B 什么都不给 —— 90 秒内解除三波危机，否则飞船原地解体。

[![在线试玩](https://img.shields.io/badge/在线试玩-立即开玩-ff8b82?style=for-the-badge)](https://cuowei-party-game-61213.app.workbuddy.host/?sharecode=FR5KERRQSO)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**在线试玩（手机扫码即玩）**：<https://cuowei-party-game-61213.app.workbuddy.host/?sharecode=FR5KERRQSO>

> 链接必须完整带上 `?sharecode=...` 参数，这是托管网关的访问凭证。

---

## 怎么玩

3 个人、3 台手机。房主打开链接建房，把二维码亮给队友，队友扫码直接进同一房间。

| 角色 | 你能看到 | 你看不到 | 你的任务 |
|---|---|---|---|
| **A · 监控雷达员** | 警报牌上跳出的荧光符号 | 任何控件、手册 | 把符号大声报给队友 |
| **B · 疯狂操作手** | 6 个纯图形控件 | 任何符号 | 照着队友口令动阀门 / 滑杆 / 线缆 |
| **C · 残缺手册员** | 3 页手写规则手册 | 现场出了什么故障 | 翻到对应那页，把规则念出来 |

**信息流**：A 报符号 → C 查手册念规则 → B 动手。任何人拿到全部信息都算作弊，所以服务端在推送层按角色裁剪视图 —— B 端任何符号字段恒为 `null`，前端拿不到就是拿不到。

### 规则模型

5 个符号 → 6 个控件的固定映射：

| 符号 | 规则 | 控件 |
|---|---|---|
| `tri` 三角 | 左阀门 上推 | 左阀门 |
| `dia` 菱形 | 滑杆 推到右（≥ 82%） | 滑杆 |
| `dot` 圆点 | 右阀门 下拉 | 右阀门 |
| `sq` 方块 | 拔掉 红线 | 线缆 |
| `vent` 泄压 | **三端同时按住 2 秒** | 三端的红色紧急钮 |

### 三波危机（90 秒）

| 波次 | 每步限时 | 步骤数 |
|---|---|---|
| 第一波 · 符号识别 | 14 秒 | 3 步 |
| 第二波 · 干扰升级 | 11 秒 | 4 步 |
| 第三波 · 长按泄压 | 13 秒 | 3 步（含一次三端同步泄压） |

**泄压是全场高潮**：三端要在 **2 秒误差内**同时按住紧急钮。服务端用自己收到按键的时间戳算 `max - min`，不信任何客户端时钟 —— 差值超过 2 秒就是失败。

### 捣乱鬼

AI 捣乱鬼会在对局中途篡改手册或干扰指令。预算制：每局保底 2 次、每步 34% 概率触发（泄压步不出场，避免搅乱同步窗口）。

### 结算

三波全解除 = 胜利，评级 S / A / B / C。结算页给每个角色一个称号 + 一句吐槽，可选接入 LLM 生成个性化战报（没配 API key 时走内置模板池）。

---

## 界面

| 门户（建房出码） | A · 雷达员 | B · 操作手 | C · 手册员 |
|---|---|---|---|
| ![门户](docs/screenshots/01-门户-二维码.jpg) | ![A](docs/screenshots/05-对局-A雷达员.jpg) | ![B](docs/screenshots/06-对局-B操作手.jpg) | ![C](docs/screenshots/07-对局-C手册员.jpg) |

大厅与结算：

| 大厅 | 泄压 | 结算 |
|---|---|---|
| ![大厅](docs/screenshots/03-大厅-B操作手.jpg) | ![泄压](docs/screenshots/08-泄压-B操作手.jpg) | ![结算](docs/screenshots/09-结算-B操作手.jpg) |

更多截图见 [`docs/screenshots/`](docs/screenshots/)。

---

## 技术架构

```
src/
├── apps/
│   ├── server/          Fastify + Socket.IO，持有全部状态与判定权
│   │   └── src/
│   │       ├── gameEngine.ts    玩法：波次、步骤、判定、泄压、捣乱鬼
│   │       ├── roomManager.ts   房间 + 按角色裁剪视图（信息隔离在这里）
│   │       ├── aiService.ts     LLM 战报（原生 fetch，无 SDK 依赖）
│   │       └── botSimulator.ts  AI 补位
│   └── web/             React 19 + Vite 6，零游戏逻辑，只渲染快照
│       └── src/
│           ├── ends/           三端界面：RadarEnd / OperatorEnd / ManualEnd
│           ├── audio.ts        WebAudio 实时合成的音乐与音效（零音频文件）
│           ├── press.ts        触摸按压反馈
│           └── scan.ts         扫码地址解析
└── packages/shared/     前后端共享的类型、事件契约、规则常量
```

### 几个关键设计

**前端零游戏逻辑**。客户端只做两件事：渲染服务端下发的快照、上报操作。所有判定（步骤对错、泄压误差、计时）在 Node 服务端。

**身份不可伪造**。操作事件里的角色从服务端 `room.players` 查，客户端 payload 里的任何身份字段都不可信。

**时间戳以服务端为准**。泄压同步误差用服务端接收时刻算，不采信客户端时钟。

**单端口部署**。3001 端口同时跑 Socket.IO 和静态托管前端产物，一个进程搞定。

**零音频文件**。背景音乐（D 小调 i–VI–III–VII，92 BPM）和操作音效全部用 WebAudio 实时合成，双总线分离（音乐不压缩，音效挂限幅器）。

**移动端优先**。触摸按压反馈走 `data-*` 属性（React 重渲染不会冲掉）、滑杆和线缆拖动直接写 DOM 绕过 React 渲染周期、静态资源 gzip + 强缓存。

---

## 本地运行

```bash
cd src
pnpm install
pnpm build          # 构建 shared → server → web
pnpm start          # 单端口启动，默认 3001
```

打开 <http://localhost:3001>，同局队友用手机扫页面上的二维码。

开发模式（前后端分离热重载）：

```bash
pnpm dev
```

### 环境变量

复制 `.env.example` 为 `.env`，全部可选：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3001` | 服务监听端口 |
| `CORS_ORIGIN` | `*` | 允许的跨域 Origin，逗号分隔 |
| `GAME_TIME_SCALE` | `1` | 对局时间倍率，**只在自动化测试时调大** |
| `LLM_API_KEY` | 空 | 战报用的大模型 key，留空走内置模板 |
| `LLM_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI 兼容接口地址 |
| `LLM_MODEL` | `deepseek-chat` | 模型名 |

### 局域网联机

同一 Wi‑Fi 下手机扫码即可。如果房主用 `localhost` 打开页面，二维码会自动换成本机局域网 IP（`/lanips` 接口提供）。

---

## 验证脚本

`src/` 下有一组自动化验证脚本，都可以直接跑：

| 脚本 | 作用 |
|---|---|
| `verify-fullround.mjs` | socket.io-client 直连三端跑完整局（不经过浏览器） |
| `verify-touch-slider.py` | CDP 派发真实触摸事件，量滑杆跟手偏差 |
| `verify-cable-drag.py` | 线缆拖动：轻点不误触、拖过阈值才触发 |
| `verify-tap-latency.py` | 点击响应：按压反馈是否即时、是否创建音频节点 |
| `verify-audio-level.py` | 分总线量音乐与音效电平 |
| `verify-audio-e2e.py` | 三端整局 + 音频触发计数 |
| `verify-public-scan.py` | 公网「房主出码 → 手机扫码进同一房」链路 |

Python 脚本需要 `playwright` 和 `pillow`。

---

## 仓库结构

```
├── src/                 源码（pnpm workspace monorepo）
├── demo/                早期单文件可玩 demo（规则与视觉的源头，双击即玩）
├── docs/                设计文档、路演脚本、真机测试清单、部署方案
│   └── screenshots/     界面截图
├── product/             原始产品文档与线框图
├── deploy/              部署脚本（早期版本，端口需按 3001 调整）
├── .env.example         环境变量模板
└── LICENSE              MIT
```

---

## 已知限制

- **实时语音已实现**（腾讯云 TRTC），但只在开局后进频道：大厅 / 准备阶段不进频道，不烧时长。微信内置浏览器可用——商业 SDK 走自己的传输层，绕开了 X5 对原生 `RTCPeerConnection` 的拦截。iOS 微信低于 14.3 只能听不能说。未配 `TRTC_SDK_APP_ID` / `TRTC_SECRET_KEY` 时语音入口自动隐藏。
- **域名与备案**。当前托管在平台域名下，如需自有域名 + ICP 备案，服务器必须是中国大陆、包年包月、至少 3 个月，且域名所有者与云账号实名同一人。
- **观战端未实现**。`buildClientView` 对非玩家身份会抛 `PLAYER_NOT_FOUND`。
- **`deploy/` 目录是早期脚本**，按老端口 8080 写的，未跟随单端口改造。

---

## License

[MIT](./LICENSE)
