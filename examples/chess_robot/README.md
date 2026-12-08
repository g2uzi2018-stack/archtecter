# 示例：中国象棋夹取机器人

演示 archtecter 如何读取一个机器人项目。

- `docs/architecture.yaml`：按《架构展示规范》编写的架构描述，依据思源《中国象棋夹取 / 环境与架构》整理，**未与 chess_robot 仓库逐项核对**。
- `log/2026-12-07/`：手写的**格式示例日志**，按《AI 开发规范》1.2.4 的格式编写，用于说明解析规则和测试解析器；不是实机记录，不能作为设备行为依据。

实现后用 `npx archtecter examples/chess_robot` 打开；配合 `tools/replay` 回放真实日志目录可演示实时效果。
