# 用户流程图与核心交互循环

## 1. 全流程主路径（进房 → 对局 → 结算 → 轮岗）

```mermaid
flowchart TD
    Start["打开 H5 页面"] --> Home["登船首页：输入昵称 + 选择首选角色或默认随机"]
    Home -->|创建房间| Create["生成 4 位房间号，进入大厅"]
    Home -->|输入房间号| Join["加入大厅（若同 clientId 掉线则无缝重连）"]

    Create --> Lobby["大厅 LOBBY：自由切换角色 / 房主增删 AI 补位"]
    Join --> Lobby

    Lobby -->|"满 3 人且全员准备"| StartGame["房主点击点火起飞"]
    StartGame --> Playing["PLAYING：120 秒四幕剧抢修"]

    Playing -->|"53s / 88s / 113s / 第4幕完成"| Sync["SYNC_RELEASE：全员同步长按泄压/点火"]
    Sync -->|"第 1/2 次成功或超时未炸"| Playing
    Sync -->|"终极曲速点火成功"| Victory["RESULT：跃迁胜利 (S/A/B/C)"]
    Sync -->|"终极点火超时"| Explosion["RESULT：飞船爆炸 (F)"]
    Playing -->|"shipHealth 归零或总倒计时结束"| Explosion

    Victory --> Report["展示 AI 毒舌塑料友谊战报"]
    Explosion --> Report
    Report -->|"房主点击再来一局"| Rotate["强制轮岗 A→B→C→A 返回大厅"]
    Rotate --> Lobby
```

## 2. 断线重连与异常处理路径

```mermaid
flowchart LR
    Refresh["玩家误刷新 / 切后台断网"] --> Keep["服务端保留原角色与统计，标记 isConnected=false"]
    Keep --> Reconnect["重新打开页面自动携带 sessionStorage.clientId 发送 room:join"]
    Reconnect --> Restore["原位恢复当前角色视图、血量、倒计时与同步状态"]
```
