# 工程实现说明 · V3.0

[如何部署](../README.md) · [产品需求](../product/README.md) · [性能与测试](docs/V3.0性能与测试.md) · [语音与隐私](docs/线上开麦接入说明.md)

项目采用 pnpm 工作区、TypeScript、React 19、Vite 6、Fastify 5 和 Socket.IO 4。一个 Node.js 进程同时提供静态页面、实时对局和房间语音。浏览器负责输入、渲染和音频播放，服务端生成本局规则并裁定每个动作。

## 1. 从哪里读代码

| 入口 | 职责 |
|---|---|
| [共享类型](packages/shared/src/types.ts) · [事件契约](packages/shared/src/events.ts) | 区分服务器房间、各岗位视图、动作和声音事件 |
| [服务入口](apps/server/src/index.ts) · [静态资源](apps/server/src/staticFiles.ts) | HTTP、Socket.IO、连接生命周期、版本与缓存策略 |
| [房间管理](apps/server/src/roomManager.ts) · [增量同步](apps/server/src/statePatch.ts) | 席位、准备、换岗、可见信息投影、逐连接差异计算 |
| [局内引擎](apps/server/src/gameEngine.ts) · [规则生成](apps/server/src/ruleGenerator.ts) | 三档难度、四幕时间表、输入判定、盲调与干扰 |
| [航线](apps/server/src/route.ts) · [应急与点火](apps/server/src/engineEmergency.ts) | 三段接力、加时奖励、颜色口令和全员持续按住 |
| [电脑船员](apps/server/src/botSimulator.ts) · [战报](apps/server/src/battleReport.ts) | 空位补齐、断线代打、本局称号和总结 |
| [应用入口](apps/web/src/App.tsx) · [网络连接](apps/web/src/net.ts) | 维护浏览器侧状态、进房与重连，按阶段切换页面 |
| [大厅与结算](apps/web/src/screens/) · [练习](apps/web/src/Training.tsx) · [航行高光](apps/web/src/CrewHighlights.tsx) | 新手引导、难度、战绩统计和重赛 |
| [雷达](apps/web/src/ends/RadarEnd.tsx) · [手册](apps/web/src/ends/ManualEnd.tsx) · [操作台](apps/web/src/ends/OperatorEnd.tsx) | 同一房间内的三种交互界面 |
| [接力小游戏](apps/web/src/RelayGame.tsx) · [音效和配乐](apps/web/src/audio.ts) | 触摸、拖动、采样音效、分幕配乐和独立音量 |
| [采集](apps/web/public/voice-capture.js) · [编解码](packages/shared/src/voiceCodec.ts) · [播放](apps/web/src/voice.ts) · [转发](apps/server/src/voice.ts) | 同房、主动加入的实时语音通路 |

## 2. 房间与对局

```mermaid
stateDiagram-v2
    [*] --> LOBBY
    LOBBY --> BRIEFING: 房主发起练习或正式开局
    BRIEFING --> LOBBY: 练习完成、跳过或超时
    BRIEFING --> PLAYING: 正式简报读完或到时
    PLAYING --> RESULT: 点火成功、船体归零或计时结束
    RESULT --> LOBBY: 换岗回大厅
    RESULT --> BRIEFING: 全员在线时换岗快速开局
    LOBBY --> [*]: 房间回收
    RESULT --> [*]: 房间回收
```

- 房间、连接映射与定时器保存在内存中。每个房间最多三席，角色互斥。页面用 `sessionStorage` 保存本标签页的船员标识和房间号，重载时尝试恢复原座位。游戏无需注册账号。
- 练习复用 `BRIEFING` 并带 `training` 字段，空闲岗位由练习逻辑代做。正式开局生成 8 个控件、9 条手册规则、航线和随机事件计划。标准计时 120 秒，新手 90 秒，疯狂 150 秒。
- 正常速度下服务端每 500 毫秒推进一次，玩家操作可触发额外推送。条件规则在故障生成时锁定分支，避免读数变化导致答案中途改变。四幕是 `PLAYING` 内部的节奏变化。
- 需要双击的按键按 450 毫秒窗口合并，超时的单击由引擎结算。点火分为输入四位密钥、持续按住两个阶段。全员按住后才开始计时，中途松手会重置。结算记录只在服务端生成一次。
- 掉线清除按住状态。对局中约 3 秒仍未重连时临时接管，重连时取消代打的延迟动作。离线席位有 30 秒宽限，游戏和简报中暂缓回收。最后一名真人退出时释放房间和相关定时器。

## 3. 三屏同步与信息边界

```mermaid
sequenceDiagram
    participant P as 浏览器
    participant S as 房间服务
    participant G as 游戏引擎
    P->>S: room:create 或 room:join
    S-->>P: room:joined 和当前岗位完整视图
    P->>S: game:operate_control 等输入
    S->>G: 核对座位、阶段与操作
    G-->>S: 更新房间并通知广播
    S->>S: 按岗位投影，再与本连接上次视图比较
    S-->>P: game:state_patch
    opt 版本不连续
        P->>S: game:state_resync
        S-->>P: game:state_update
    end
    S-->>P: 结算完整视图和本局战报
```

**先按岗位筛选，再计算变化。** 雷达得到当前故障与压力仪表，手册得到本局印刷条目，操作手得到按位置排序的面板。只有轮到的岗位能看到当前接力的输入和输出。口令传达前仅持有者可见，传达后输入者才收到颜色列表。

V3 浏览器在握手时声明 `statePatches: 1`。服务端按连接保存独立基线，在简报和对局内发送变化的顶层字段。数组整体替换，空值用 `null` 明确清除。房间、身份、岗位或阶段变化时发送完整视图。老客户端继续收取完整快照。新版只在结算时接收历史日志，避免整局重复传输。

浏览器按到达顺序合并每个版本，同一动画帧内可合并多次绘制。若 `baseVersion` 与本地版本不一致，请求一次完整视图并等同步恢复。纯时钟更新按岗位和当前计时需求决定是否重绘。连接超时提示由独立计时器触发。

## 4. 静态文件和音频

- Vite 为入口、样式、字体和音效采样生成含内容指纹的文件名。二维码编码模块按需加载。[构建脚本](apps/web/scripts/compress.mjs)预生成 Brotli 与 gzip 文件，仅保留更小的版本。
- 服务进程启动时读入本次构建。带指纹资源缓存一年，HTML 与语音采集脚本需要重新验证，支持 ETag 与 304。替换构建后必须重启进程。
- Web Audio 分开控制配乐与音效。配乐随幕次、低船体、点火和胜负切换。页面隐藏、全局静音或配乐音量归零时停止调度。房间语音有独立控制和播放队列。
- 语音帧通过现有连接转发，只有显式加入的同房船员可以收发。音频不进房间快照、日志或结算。具体参数与兼容规则见[语音说明](docs/线上开麦接入说明.md)。

## 5. 开发、测试与打包

以下命令从本目录执行，使用 Node.js 22+ 和 pnpm 10.15.1。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

开发前端使用 5173，默认代理到 3001。结束开发进程后，可按下表验证生产构建。

| 命令 | 检查内容 |
|---|---|
| `pnpm typecheck` | 编译共享类型并检查服务端、前端 |
| `pnpm test:all` | 类型检查、五组服务端测试、生产构建。测试使用本机 3102 和 3103 端口 |
| `pnpm start` | 运行已构建的前后端，默认 3001 |
| `pnpm bench` | 在临时端口启动测试进程，默认并行 24 个三人房间 |
| `pnpm release:pack` | 用 Python 3 和 pnpm 生成跨平台 ZIP 与 SHA-256，输出在仓库根目录的 `dist/release/` |
| `pnpm release:check` | 校验 ZIP，在中文路径解压、启动、检查版本和静态资源，再关闭进程 |
| `pnpm release:check --chromium /usr/bin/chromium` | 在上述验证基础上，运行浏览器和模拟麦克风测试 |

浏览器测试额外需要 Python 3.10+、Python Playwright 与 Chromium。按本机路径替换 `/usr/bin/chromium`。详细命令与测量边界见[验证报告](docs/V3.0性能与测试.md)。

### GitHub Pages 单人完整航行

在 src 目录安装依赖并运行 `pnpm build:shared`，再在 `apps/web` 下运行 `pnpm exec vite build --config vite.trial.config.mjs`。将生成的 `src/dist/trial/` 内容（含 .nojekyll）发布到 gh-pages 分支根目录。main 的更新不会自动同步到网页版。

单人入口 `apps/web/src/trial.tsx` 复用正式游戏界面。独立构建将网络模块替换为 `localGame.ts`，在浏览器中运行 GameEngine、RoomManager 和两个电脑船员。手册员需匹配雷达线索发送指令，操作手通过屏幕获取口令，雷达员长按通报。刷新页面会结束当前航行。多人版本仍按原流程启动。
