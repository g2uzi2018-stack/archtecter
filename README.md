# archtecter

把项目架构画成一块**实时画板**：每个功能单元一张卡片，单元之间用连线标出数据与控制关系，卡片上的状态、读数和最近事件来自项目已有的运行日志；点击单元可查看判定依据、读数、实时日志、组成与入口、相关文档。

首要场景是 ROS 2 机器人项目，也适用于其他按功能模块写日志的项目。画板只读，不控制设备。

## 当前状态

**设计阶段**，尚未实现。可以查看：

| 内容 | 位置 |
| --- | --- |
| 方案总览：目标、数据链路、技术选型、里程碑 | [design/01-方案总览.md](design/01-方案总览.md) |
| 架构展示规范（草案）：单元颗粒度、描述文件格式、状态语义、AI 起草流程 | [design/02-架构展示规范.md](design/02-架构展示规范.md) |
| 视觉与交互：设计令牌、组件、动效 | [design/03-视觉与交互.md](design/03-视觉与交互.md) |
| 开源参考与选型 | [design/04-开源参考与选型.md](design/04-开源参考与选型.md) |
| 视觉原型（单文件，模拟数据） | [design/prototype/index.html](design/prototype/index.html) |
| 示例项目描述文件与格式示例日志 | [examples/chess_robot/](examples/chess_robot/) |

查看视觉原型：用浏览器直接打开 `design/prototype/index.html`，无需安装依赖、无需联网。

## 工作方式（实现后）

```text
目标项目/docs/architecture.yaml ─┐
目标项目/log/YYYY-MM-DD/*.log ───┼─▶ archtecter（Node.js）─SSE─▶ 浏览器画板
目标项目/src/*/README.md ────────┘
```

```bash
npx archtecter <目标项目根目录>          # 启动画板（默认 http://localhost:5177）
npx archtecter check <目标项目根目录>    # 校验描述文件
```

## 规则来源

本项目遵循思源笔记《AI 开发规范》；项目内的 AI 开发约束见 [AGENTS.md](AGENTS.md)。
