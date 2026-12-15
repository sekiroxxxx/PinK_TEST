# QA 工作台内置执行器体验包

本包使用锁定依赖在干净环境中构建，已内置：

- QA Workbench
- `creator-build` 执行器及其运行依赖
- 对应宿主的 Node.js 运行时（Windows 为 `resources/runtime/node.exe`，macOS 为 `resources/runtime/node`）
- 公共契约（`@qa/automation-contracts`）

## 启动与使用

1. 先解压完整目录，不要单独移动主程序（Windows：`QA-Workbench.exe`；macOS：`QA Workbench.app`）。
2. 从解压目录直接启动应用。
3. 打包版默认使用包内 `resources/plugins` 作为执行器目录，并默认优先使用随包 Node 运行时，无需在目标机单独安装 Node.js。
4. 在「自动化测试」中选择「Creator 构建测试」，按本机环境选择 Creator 直启或 Dashboard 路径与测试工程。

目标 Creator / Dashboard 安装、Dashboard 登录状态、测试工程、Android SDK/NDK 及平台构建材料不包含在本包中，需要 QA 在本机准备。

## 反馈与留证

反馈问题时请附带同目录 `build-info.json` 中的 `buildId`，以及：

- Windows 版本与架构
- Creator / Dashboard 完整路径和实际版本
- 测试工程完整路径与启动方式（Creator 直启或 Dashboard）
- 平台 ID、原生任务 ID 与最终状态（通过 / 失败 / 受阻 / 状态不明）
- 本轮输出记录目录、日志与必要的界面截图

反馈中不要包含密码、签名材料或登录凭据。个人备份不包含自动化输出目录，请另行保留轮次目录。
