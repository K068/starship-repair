# 错位视野 · 星际破船抢修队

![从粉色圆环到绿色按键，线索穿过三块屏幕](product/ui-wireframes/cover.svg)

<p align="center"><b>3 人协作　·　90–150 秒一局　·　扫码加入　·　网页实时语音</b></p>
<p align="center"><a href="https://k068.github.io/starship-repair/"><b>▶ 直接开玩 · 单人完整航行</b></a>　无需安装，另两岗由电脑接手。三人联机与语音请下载运行包。</p>
<p align="center"><a href="https://github.com/K068/starship-repair/raw/e3291636161c42052ba41e4b4d138842d3faec4b/starship-repair-v3.0.0.zip"><b>下载可运行包 · 2.4 MB</b></a>　｜　<a href="product/README.md">产品需求</a>　｜　<a href="product/user-flow.md">用户流程</a>　｜　<a href="src/README.md">技术实现</a>　｜　<a href="src/docs/V3.0性能与测试.md">测试报告</a></p>

## “粉色圆环！”　“我这儿根本没有粉色键！”

你是操作手。雷达员刚报出第一处故障，倒计时只剩 **11.9 秒**。看一眼中间的手册，你会按哪颗键？

| ① 雷达员 A · 报出图案 | ② 手册员 C · 查找口令 | ③ 操作手 B · 执行维修 |
|:---:|:---:|:---:|
| ![ALPHA 粉色圆环](product/ui-wireframes/radar.png) | ![引擎舱手册](product/ui-wireframes/manual.png) | ![四键双开关双旋钮操作台](product/ui-wireframes/operator.png) |

<details>
<summary><b>揭晓答案 · 看三位船员如何接上这句话</b></summary>

> **A**　“ALPHA，粉色圆环，剩十一秒！”<br>
> **C**　“引擎舱第一条，绿色按键，点一下！”<br>
> **B**　“左上角绿键，收到。”

上面是同一局、同一秒的三张实机截图。真正玩起来，每人只能看到其中一张。下一局，手册和面板都会重新生成，刚记住的答案可能就失效了。

</details>

## 三个人，谁都看不全

《错位视野》是一款三人协作的网页派对游戏。飞船即将解体，雷达员只看得见故障，手册员才知道修法，按键却在操作手面前。每局图案与解法都会重新配对。三人得靠语音传递线索、识破假指令，最后一起按住点火钮，逃出生天。

| 一局里的三个瞬间 | 队伍要做的决定 |
|---|---|
| **开局 · 抢回几秒** | 转指针、滑译码盘、拖线接通。16 秒内完成三棒能给后续故障加时，可第一处故障已经响了。先救哪边？ |
| **途中 · 谁的手册可信** | 手册可能被篡改，只有雷达员收到警告。操作手已经准备按键，雷达员得及时叫停，广播正确的第一步。 |
| **终局 · 一起按住** | A 念出四个颜色，B 依次输入。三人同时按住点火钮满 2 秒才能跃迁。有人提前松手，全队重新计时。 |

战报会告诉你哪一棒掉了链子、谁在船体濒危时救了全队。换岗再开一局，就知道刚才队友为什么那么着急了。[查看三岗接力与结算画面 →](product/ui-wireframes/README.md)

## 评委试玩路线

**一个人也能体验。** [打开网页版](https://k068.github.io/starship-repair/)，选「疯狂操作手」和「新手」，点「点火起飞」。看到船员口令后，按颜色和动作操作。下一局可以换岗，亲自通报故障或查手册发送指令。

**三个人推荐同桌玩。** 两名队友扫码加入，各选一个岗位，先别互看屏幕。全员准备后由房主开局。异地组队可以用网页语音，手机开麦需要 HTTPS。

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
git clone --depth 1 https://github.com/K068/starship-repair.git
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

## 工程亮点

服务端先按岗位筛选信息，再发送发生变化的字段。掉线约 3 秒后电脑船员临时接管，重连时原玩家接回岗位。

| 本地测试 | V2.5 | V3.0 |
|---|---:|---:|
| 24 个房间，每次状态消息平均大小 | 6,272 B | **286 B** |
| 开局 12 秒，三屏 React 提交次数 | 216 | **48** |
| 每帧语音载荷 | 1,024 B | **260 B** |

[查看测试环境、完整数据与复测步骤](src/docs/V3.0性能与测试.md)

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
