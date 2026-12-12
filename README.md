# 错位视野 · 星际破船抢修队

**三个人，三块屏幕，一艘等着抢修的飞船。** 雷达员看得见故障，手册员查得到解法，操作手摸得到控件。把一句口令传对，船就能多撑一会儿。最后，全队得同时按住点火钮。

[下载 V3.0.0 正式版](https://github.com/K068/starship-repair/releases/tag/v3.0.0) · [产品需求](product/README.md) · [用户流程](product/user-flow.md) · [界面图集](product/ui-wireframes/README.md) · [实现说明](src/README.md) · [测试报告](src/docs/V3.0性能与测试.md)

| ① 雷达员 A 报故障 | ② 手册员 C 查步骤 | ③ 操作手 B 动手 |
|:---:|:---:|:---:|
| ![雷达显示 ALPHA 粉色圆环](product/ui-wireframes/radar.png) | ![引擎舱手册中粉色圆环对应绿色按键](product/ui-wireframes/manual.png) | ![操作台左上角是绿色按键](product/ui-wireframes/operator.png) |
| “ALPHA，粉色圆环！” | “绿色按键，点一下。” | 点左上角绿键，确认反馈。 |

三张图来自同一局的第 7 秒。下一局手册和控件会重新生成，记住说话顺序就够了。

## 如何部署

### 方式一　运行发布包

房主电脑需要 [Node.js](https://nodejs.org/) 22 或更新版本，推荐 24 LTS。队友只需要手机浏览器。

1. 打开 [GitHub Releases](https://github.com/K068/starship-repair/releases/tag/v3.0.0)，下载 **`starship-repair-v3.0.0.zip`**。GitHub 自动生成的 `Source code` 需要按方式二构建。
2. 完整解压。Windows 双击 `start.cmd`，macOS 或 Linux 在解压目录执行 `sh start.sh`。所有平台都能直接执行 `node start.mjs`。
3. 保持终端运行，房主打开 <http://localhost:3001>。同一局域网内的队友用系统浏览器扫二维码，或打开页面上的局域网地址再输入四位房间号。
4. 访问 <http://localhost:3001/health> 可检查服务。正常时会看到 `ok` 为 `true`、`version` 为 `3.0.0`。按 Ctrl+C 停止服务。

包内带编译产物与运行依赖。安装好 Node.js 后，局域网游玩无需外网、数据库或第三方服务账号。可用同页的 `SHA256SUMS.txt` 校验下载。

### 方式二　从源码部署

使用 Git、Node.js 22+ 和 pnpm 10.15.1。以下命令构建并启动前后端，默认只需一个端口。

```sh
git clone --branch v3.0.0 --depth 1 https://github.com/K068/starship-repair.git
cd starship-repair/src
npm install --global pnpm@10.15.1
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

开发时可将最后两条换成 `pnpm dev`，前端访问 <http://localhost:5173>，服务端使用 3001。正式构建更新后重启服务，确保页面和静态资源属于同一版。

### 局域网与 HTTPS

- **手机扫码**需要连接到同一可互访的网络。手机上的 localhost 指向手机自己。多网卡环境可用 `PUBLIC_ORIGIN` 指定实际访问地址，防火墙需允许队友访问游戏端口。
- **网页开麦**需要可信 HTTPS 或本机 localhost，并由玩家主动允许麦克风。手机通过普通 HTTP 局域网地址仍可游戏。同桌直接说话即可。详见[语音说明](src/docs/线上开麦接入说明.md)。
- **公网部署**时，在域名入口配置 HTTPS，将根路径、`/socket.io/` 和 `/voice-capture.js` 一起转发至同一服务，保留 WebSocket 升级头。[Nginx 示例](src/deploy/nginx.conf)提供 HTTP 反向代理，证书需单独配置。房间存在进程内存中，请按[单进程配置](src/deploy/ecosystem.config.cjs)运行。重启会结束当前对局。

可选配置写在仓库根目录或运行包根目录的 `.env`，参照[示例](.env.example)。修改后重启。

| 变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` | `3001` | HTTP 与 Socket.IO 共用的监听端口 |
| `PUBLIC_ORIGIN` | 自动识别 | 二维码使用的地址，例如 `https://game.example.com`，不带路径 |
| `CORS_ORIGIN` | `*` | 允许访问的前端来源，多个地址用英文逗号分隔 |
| `GAME_TIME_SCALE` | `1` | 仅供本地测试加速，正常游玩保持 1 |

## 第一局怎么玩

1. 进入大厅，选一个空闲岗位。房主可开启「30 秒新手练习」，空位会临时有人代做。正式开局前用「加 AI」补齐空位，所有真人点「准备」，房主点「点火起飞」。
2. 开局有 16 秒的航线接力。轮到你才操作，雷达转指针、手册滑译码盘、操作台拖线。成功给后续故障加时，错过仍可继续。
3. 同时出现多处故障时先报代号，优先处理倒计时最短的一处。船体归零即失败。进入点火后，A 念出四个颜色并点「传达口令」，B 依次输入，全员同时按住点火钮满 2 秒。
4. 结算页显示航行高光和每人贡献。房主可换岗回大厅，或在所有人在线时直接换岗再来一局。

## 仓库导航

```text
.
├── README.md                   部署与快速试玩
├── src/
│   ├── README.md               工程实现说明
│   ├── apps/web/               游戏界面、控件、音频
│   ├── apps/server/            房间、规则、结算、语音转发
│   ├── packages/shared/        类型、事件和音频编解码
│   ├── deploy/                 反向代理与进程配置
│   ├── scripts/                性能测量与打包
│   └── docs/                   测试报告与语音接入说明
└── product/
    ├── README.md               产品需求文档（PRD）
    ├── user-flow.md            用户流程图
    └── ui-wireframes/          三端界面、接力与结算截图
```

项目代码采用 [MIT 许可](LICENSE)。[得意黑字体](src/apps/web/public/LICENSE-SmileySans.txt)和[音效素材](src/apps/web/public/sfx/quiet/CREDITS.txt)沿用各自的许可与署名。前端构建会生成 `THIRD-PARTY.txt`。
