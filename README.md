# 星际破船抢修队（错位视野）

> **微派网络 TRACK 02 · 多人互动赛道参赛作品**  
> 3 名船员贪便宜买了一艘二手星际破船「拼夕夕号」，起飞后全身零件漏电、过热、闹罢工。每人手机屏幕完全不同且严禁偷看，必须在 **120 秒四幕剧** 内靠口头大喊配合、双人盲调与同步点火完成曲速跃迁，否则飞船原地解体！

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![pnpm workspace](https://img.shields.io/badge/pnpm-workspace-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

- **在线试玩地址**：待部署上线后补充（支持单端口部署直接扫码即玩）
- **仓库定位**：严格遵循赛事提交规范，纯内存无数据库、Type-Safe 契约先行、支持 AI 机器人补位与 LLM 塑料友谊战报。

---

## 一、 核心亮点

1. **真·非对称错位视野（防偷看 + 防背板）**
   - 服务端在网络推送层（[`buildClientView`](src/apps/server/src/roomManager.ts)）按角色裁剪视图：
   - **A 监控雷达员**：看不到控件位置和手册正文，甚至**没有规则编号**，只能口述「分舱 + 图标 + 波纹颜色 + 仪表数值」。
   - **B 疯狂操作手**：面前只有 8 个纯图形控件（分第一排 / 第二排），完全靠队友指挥操作。
   - **C 残缺手册员**：拥有 9 条分舱图鉴与实时条件分支，必须向 A/B 反向询问血量、电力或面板布局。
2. **三端全员有活干（消灭工具人）**
   - **雷达干扰与稳压**：A 遇电磁雪花屏必须狂点去噪；冷却 15 秒的「紧急稳压」可消耗 20% 电力为全故障续命 +4 秒。
   - **停电手摇发电**：电力跌破 30% 时 C 黑屏，狂点「手摇发电机」可加速提前通电。
   - **双人实时盲调**：第 2、3 幕刷出「曲速压力盲调」，B 只能盲按 `-10 / -3 / +3 / +10`，全靠 A 盯着指针喊左/右/停住。
3. **120 秒四幕剧 + 第 3 幕隐形信任危机**
   - 第 3 幕 AI 暗中篡改一条手册时，**对 C 和 B 完全隐瞒被篡改事实**，仅在 A 的雷达端弹出绝密红框密报，制造真实的“内鬼错觉”与爆笑甩锅。
   - 支持第 3~4 幕双线并发故障、连击超频（Overclock）回血回电与缩短同步长按时长。
4. **AI 赋能开黑闭环**
   - **AI 机器人补位**：1~2 人也能随时加满 3 人局试玩（机器人 A/C 语音弹幕喊话、机器人 B 自动操作并带 15% 喜剧失误率）。
   - **AI 毒舌塑料友谊战报**：局末基于真实失误、黑屏次数、同步延迟生成严格 JSON 战报与趣味称号，具备 **4 秒硬超时自动降级本地模板** 的兜底保障。

---

## 二、 仓库目录结构

```text
starship-repair/
├── README.md                         # 【赛事必交】项目介绍与完整部署/启动指南
├── LICENSE                           # MIT 开源协议
├── .env.example                      # 环境变量模板（含端口、CORS、LLM 配置）
├── .gitignore
├── deploy/                           # 生产环境部署配置（Nginx 反向代理 + PM2）
│   ├── ecosystem.config.cjs
│   └── nginx.conf
├── product/                          # 【赛事必交】产品设计文档目录
│   ├── README.md                     # 【赛事必交】完整 PRD 文档
│   ├── user-flow.md                  # 用户主流程与异常恢复流程图
│   └── ui-wireframes/                # 原型图与 UI 截图归档目录
│       └── README.md
└── src/                              # 【赛事必交】Monorepo 源码根目录
    ├── README.md                     # 【赛事必交】后端架构、状态机与实现说明
    ├── package.json                  # workspace 根脚本
    ├── pnpm-workspace.yaml
    ├── pnpm-lock.yaml
    ├── packages/
    │   └── shared/                   # 前后端唯一 TypeScript 契约（@starship/shared）
    │       └── src/
    │           ├── types.ts          # 状态机、角色、控件、规则、战报类型定义
    │           ├── events.ts         # Socket.IO 双向事件常量与 Payload 类型
    │           └── index.ts
    └── apps/
        ├── server/                   # Node.js + Fastify + Socket.IO 服务端（纯内存）
        │   └── src/
        │       ├── index.ts          # 服务入口、健康检查、单端口静态托管
        │       ├── roomManager.ts    # 房间生命周期、clientId 无缝重连、视图裁剪
        │       ├── ruleGenerator.ts  # 9 规则分舱题库、条件分支、假手册与盲调生成
        │       ├── gameEngine.ts     # 120s 四幕剧 500ms Tick 引擎与同步泄压
        │       ├── botSimulator.ts   # AI 机器人 A/B/C 补位行为模拟器
        │       ├── aiService.ts      # OpenAI SDK 战报生成（4s 超时本地模板兜底）
        │       ├── testSimulation.ts # 3 客户端全玩法端到端自动化模拟脚本
        │       └── testRound3.ts     # 随机分配/切换/机器人/超时兜底专项测试
        └── web/                      # Vite + React 19 + TS + Tailwind CSS v4 客户端
            ├── vite.config.ts
            └── src/
                ├── App.tsx
                ├── constants.ts
                ├── index.css
                └── main.tsx
```

---

## 三、 如何部署与本地启动

### 1. 环境要求

- **Node.js**：`v20.0.0` 及以上（推荐 `v22 LTS`）
- **包管理器**：`pnpm`（`v9+` / `v10+`，可通过 `npm install -g pnpm` 安装）

### 2. 环境变量配置（可选）

项目不配置任何 Key 也能完整运行（AI 战报自动走本地模板兜底）。如需开启大模型毒舌战报，在仓库根目录复制 `.env.example` 为 `.env`：

```bash
cp .env.example .env
```

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `3001` | 服务端 HTTP 与 Socket.IO 监听端口 |
| `CORS_ORIGIN` | `*` | 允许跨域的来源，多域名以英文逗号分隔 |
| `GAME_TIME_SCALE` | `1` | 对局时间倍率（正常局为 `1`，自动化测试可设为 `12`） |
| `LLM_API_KEY` | 空 | 兼容 OpenAI 协议的模型 API Key（留空则自动降级本地战报） |
| `LLM_BASE_URL` | `https://api.deepseek.com/v1` | 模型接口地址（支持 DeepSeek / 豆包 / 通义千问等） |
| `LLM_MODEL` | `deepseek-chat` | 使用的模型名称 |

### 3. 本地开发启动（前后端热更新）

```bash
cd src
pnpm install
pnpm build:shared
pnpm dev
```

- 前端 Vite 开发服务：`http://localhost:5173`（已配置将 `/socket.io` 与 `/health` 代理至 `3001`）
- 后端 Fastify + Socket.IO：`http://localhost:3001`（健康检查：`GET http://localhost:3001/health`）

> 同浏览器开 3 个标签页即可自测三人联机（每页使用独立 `sessionStorage` 身份），也可单人建房后点击「添加 AI 补位」立即试玩。

### 4. 单端口生产模式（本地打包联机 / 局域网手机试玩）

服务端内置静态资源托管（自动服务 `src/apps/web/dist`），只需运行一个进程即可同时提供页面与 WebSocket：

```bash
cd src
pnpm install
pnpm build
pnpm --filter server start
```

访问 `http://localhost:3001`（同一 Wi-Fi 下手机可直接访问 `http://<电脑局域网IP>:3001`）。

### 5. 云服务器生产部署（Linux + PM2 + Nginx）

因房间状态全量存储在单进程内存 `Map` 中，**请保持 PM2 单进程（`instances: 1`）运行**：

```bash
# 1. 拉取代码并构建全量产物
git clone https://github.com/K068/starship-repair.git
cd starship-repair
cp .env.example .env    # 按需填入 LLM_API_KEY

cd src
pnpm install --frozen-lockfile
pnpm build
cd ..

# 2. 使用 PM2 启动服务端（内置托管前端 dist）
npm install -g pm2
pm2 start deploy/ecosystem.config.cjs
pm2 save

# 3. 配置 Nginx 反向代理（含 /socket.io/ WebSocket 升级头）
sudo cp deploy/nginx.conf /etc/nginx/conf.d/starship-repair.conf
# 编辑配置中的 server_name 为你的域名或公网 IP 后重载：
sudo nginx -t && sudo systemctl reload nginx
```

### 6. 自动化测试与校验命令

```bash
cd src

# 全工作区类型检查（shared + server + web）
pnpm typecheck

# 3 真人客户端 120 秒全玩法端到端模拟（12x 倍速，约 10 秒完成）
pnpm --filter server sim

# 随机角色/切换、AI 机器人补位、4 秒 LLM 超时硬兜底专项测试
pnpm --filter server test:r3
```

---

## 四、 团队协作目录分工

- **前端 / 产品同学**：维护 [`product/`](product/README.md) 文档与 [`src/apps/web/`](src/apps/web) UI/动效。
- **后端 / 架构同学**：维护 [`src/packages/shared/`](src/packages/shared)、[`src/apps/server/`](src/apps/server) 与 [`deploy/`](deploy/)。
