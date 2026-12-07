# 星际破船抢修队（错位视野）

微派网络 TRACK 02 多人互动赛道参赛作品——3 人非对称信息协同抢修派对游戏。

## 目录结构

- `product/`：PRD 与产品策划文档（由前端/产品队友维护）
- `src/`：`pnpm workspace` Monorepo 工程根目录
  - `src/packages/shared/`：前后端共享 TypeScript 类型与 Socket.IO 事件契约
  - `src/apps/server/`：Node.js + Fastify + Socket.IO 权威状态机服务端
  - `src/apps/web/`：Vite + React + TypeScript + Tailwind CSS H5 客户端

## 本地快速启动

```bash
cd src
pnpm install
pnpm build:shared
pnpm --filter server dev
# 另开终端启动前端（默认端口 5173，已代理 /socket.io 与 /health 到 3001）
pnpm --filter web dev
```

> 生产部署与完整架构说明将在第 4 轮补充完善。
