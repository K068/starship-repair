# 用户流程图

[产品需求](README.md) · [实机界面](ui-wireframes/README.md) · [部署说明](../README.md)

## 从建房到下一局

```mermaid
flowchart TD
  home["打开游戏"] --> method{"已有队友的房间吗？"}
  method -->|没有| create["生成四位房间号和邀请二维码"]
  method -->|有| join["扫码、打开邀请链接或输入房号"]
  create --> lobby["进入大厅，选择空闲岗位"]
  join --> valid{"能加入吗？"}
  valid -->|成功| lobby
  valid -->|房间无效、已满或已开局| retry["查看提示，重输房号或自己建房"]
  retry --> method
  lobby --> intro{"需要练习吗？"}
  intro -->|是| drill["通报 → 查手册 → 按键 → 同步点火"]
  drill -->|完成或跳过| lobby
  intro -->|否| prep["房主选难度，邀请队友或加 AI"]
  prep --> ready{"三席在线并准备？"}
  ready -->|否| prep
  ready -->|是| brief["房主点击点火起飞，阅读简报"]
  brief --> game["四幕抢修与三岗接力"]
  game --> ending{"船体仍大于 0 且到达点火阶段？"}
  ending -->|是| ignition["传达四位颜色密钥，输入后全员按住 2 秒"]
  ending -->|船体耗尽或航行超时| lost["失败"]
  ignition -->|成功| won["曲速跃迁"]
  ignition -->|超时或船体归零| lost
  lost --> report["查看战报、贡献和下一局建议"]
  won --> report
  report -->|换岗回大厅| lobby
  report -->|全员在线，换岗快速开局| brief
  report -->|离开| exit["退出房间，释放麦克风"]
```

开麦是可选动作。玩家可以在大厅、抢修中或结算时加入和退出，权限被拒时游戏继续。

## 一处故障的协作过程

```mermaid
sequenceDiagram
  participant A as A 雷达员
  participant C as C 手册员
  participant B as B 操作手
  participant G as 游戏服务
  G-->>A: ALPHA，粉色圆环，显示剩余时间
  A->>C: 按住通报并说出代号和图案
  C->>C: 翻到引擎舱，找到对应条目
  opt 手册被篡改
    G-->>A: 显示校正提示
    A->>G: 长按广播校正
    G-->>C: 更新对应步骤
  end
  C->>B: 绿色按键，点一下
  B->>G: 点击左上角绿键
  alt 步骤正确
    G-->>B: 控件反馈
    G-->>A: 该故障解除或进入下一步
  else 步骤错误
    G-->>B: 误操作反馈
    G-->>A: 更新船体和电力
    A->>C: 确认代号，重新核对条件
  end
```

示例中的颜色与本局[实机图](ui-wireframes/README.md)一致。玩家间的口令可以当面说，也可以通过房间语音传达。

## 网络波动与恢复

```mermaid
flowchart LR
  ingame["正常游戏"] --> event{"出现哪种情况？"}
  event -->|更新缺失| gap["请求当前岗位的完整状态"]
  gap --> ingame
  event -->|连接断开| pause["停止发言，显示正在重连"]
  pause -->|短时间内恢复| resume["回到原岗位"]
  pause -->|对局中约 3 秒仍未恢复| bot["电脑船员临时接管"]
  bot -->|原玩家重连| resume
  resume -->|按需重新开麦| ingame
  pause -->|房间已经结束并回收| restart["返回入口，重新建房或加入"]
```
