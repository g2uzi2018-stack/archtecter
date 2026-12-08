# archtecter

把项目架构画成一块**实时画板**：每个功能单元一张卡片，单元之间用连线标出数据与控制关系，卡片上的状态、读数和最近事件来自项目已有的运行日志；点击单元可查看判定依据、读数、实时日志、组成与入口、相关文档。

首要场景是 ROS 2 机器人项目，也适用于其他按功能模块写日志的项目。画板只读，不控制设备。

## 当前状态

**M1 已实现**。画板自动布局，显示单元状态、读数和实时日志，详情可查看组成、入口和文档路径。

| 内容 | 位置 |
| --- | --- |
| archtecter 自身的架构描述 | [docs/architecture.yaml](docs/architecture.yaml) |
| 方案总览：目标、数据链路、技术选型、里程碑 | [design/01-方案总览.md](design/01-方案总览.md) |
| 架构展示规范（草案）：单元颗粒度、描述文件格式、状态语义、AI 起草流程 | [design/02-架构展示规范.md](design/02-架构展示规范.md) |
| 视觉与交互：设计令牌、组件、动效 | [design/03-视觉与交互.md](design/03-视觉与交互.md) |
| 开源参考与选型 | [design/04-开源参考与选型.md](design/04-开源参考与选型.md) |
| 视觉原型（单文件，模拟数据） | [design/prototype/index.html](design/prototype/index.html) |
| 示例项目描述文件 | [examples/chess_robot/](examples/chess_robot/) |

查看视觉原型：用浏览器直接打开 `design/prototype/index.html`，无需安装依赖、无需联网。

## 安装与使用

需要 Node.js 22 或更高版本。在仓库根目录运行：

```bash
npm ci
npm run build
npm start -- /path/to/project
npm start -- check /path/to/project
```

默认访问 <http://127.0.0.1:5177>。在可信局域网共享画板时，运行
`npm start -- /path/to/project --host 0.0.0.0`，其他设备使用服务主机的局域网 IP 和端口访问。
`--port` 可更改端口，`--recent 5m` 和 `--active 30s` 可调整两种状态时间窗口。
`check` 打印描述文件的错误与警告，有错误时退出码为 1。

画板只读。它从目标项目的 `docs/architecture.yaml` 获取画板结构，从日志读取事件，并通过 SSE 更新页面。

## 自我演示

```bash
npm start -- check .
npm start -- . --host 127.0.0.1 --port 5178
```

打开 <http://127.0.0.1:5178> 可看到 archtecter 自身的 5 个功能单元和 2 个外部实体。
服务把运行日志写入 archtecter 自己的 `log/YYYY-MM-DD/`。有页面接入时，
日志跟踪和实时推送会立即各写一条汇总，随后约每 10 秒更新一次。

## 规则来源

本项目遵循思源笔记《AI 开发规范》；项目内的 AI 开发约束见 [AGENTS.md](AGENTS.md)。
