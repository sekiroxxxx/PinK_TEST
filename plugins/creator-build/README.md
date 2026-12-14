# Creator Builder 执行器

首个联调目标为 macOS 上 Creator 3.8.7 的 Web Desktop。CLI 使用本目录下的 Creator 接入器，安装依赖后可在已有工程上运行。Dashboard 模式采用本机安装和现有登录环境。

```sh
npm ci
node cli/index.mjs run --dashboard /Applications/CocosDashboard.app \
  --creator /Applications/Cocos/Creator/3.8.7/CocosCreator.app \
  --project /absolute/path/to/project --version 3.8.7 \
  --platform web-desktop --platform web-mobile --cases cases.json > result.json
```

同一轮使用一个 Creator 会话。CLI 读完真实表单后写出新的 `cases.json`，并等待输入。编辑 `cases[].steps`，保留本轮要执行的平台。输入 `execute` 后开始构建，队列空闲后交给 QA。输入 `execute close` 可在安全收尾时关闭本轮启动的 Creator 和 Dashboard。输入 `quit` 或结束标准输入会停止本轮并断开连接，保留窗口。

省略 `--platform` 时从本轮 Builder 发现所有平台。每个平台的观察结果在 `platforms` 中说明，字段未开放的原因记录在 `platforms[].fieldDiagnostics`。可编辑字段保存在 `cases[].editableFields`，即使该平台没有名称和压缩的建议步骤，也可从实际字段中选值并填入 `steps`。
如需直接沿用当前配置构建，给该用例设置 `"useCurrentConfiguration": true` 并保留 `steps: []`。`run` 只执行准备阶段已核验的平台，修正用例文件后可在同一会话再次发起。
所选字段规则全部失效时，该项受阻。部分规则失效时，结果保留这些字段及原因。生成用例时通过 Creator Builder 将 SUD 的「构建其他平台时也构建此平台」保存为关闭。SUD 仍可作为独立平台选择。直接用现有用例执行时沿用目标工程已保存的设置。

也可以用独立命令保存和执行用例。独立准备在安全收尾时关闭本命令启动的 Creator 和 Dashboard，后续执行可以重新从 Dashboard 打开工程。

```sh
node cli/index.mjs prepare --dashboard /Applications/CocosDashboard.app \
  --creator /Applications/Cocos/Creator/3.8.7/CocosCreator.app \
  --project /absolute/path/to/project --version 3.8.7 --platform web-desktop > cases.json
node cli/index.mjs execute --dashboard /Applications/CocosDashboard.app \
  --creator /Applications/Cocos/Creator/3.8.7/CocosCreator.app \
  --project /absolute/path/to/project --version 3.8.7 --cases cases.json > result.json
```

CLI 输出实际控件操作、保存值、原生任务参数、终态及输出路径。所选字段已有目标值时，保存值和原生任务参数仍会核对。Web Desktop 和 Web Mobile 的原生构建成功后，`artifactCheck` 单独记录该任务输出目录中 `index.html` 的检查结果。提交状态不明时保留现场。

保存的用例包含平台和目标步骤。准备结果里的 `identity` 记录生成来源，执行结果用 `caseSource` 保留这份信息。此次接入的 Creator 和工程由 CLI 参数指定。进入实际表单后，执行器核验所选平台、字段、类型及候选值。

调用方有已核验的会话时，可以从 `executor/index.mjs` 调用 `prepareCases(session, { platformIds })` 和 `executeCases(session, input)`，自行用接入器管理会话生命周期。当前 JSON 是 CLI 联调输入。

用例生成、表单操作、冻结计划及原生任务核对源自 `builder-ui-test-extension` PR #19 的 `e1691f6`。运行时通过外部 Playwright 会话读取 Builder 页面已加载的产品模型，以及 Creator 自己的任务队列。使用 `npm test` 可运行任务回执回归，设置 `CREATOR_TEST_BROWSER` 后同时运行浏览器夹具。

Node.js 24 下运行 `node --experimental-test-module-mocks --test tests/prepare-cases.test.mjs connectors/launcher/scenarios/usage.mjs`，覆盖多平台准备、无默认步骤的字段返回和接入器收尾。

## QA 工作台

工作台通过本目录的 `qa-plugin.json` 加载 Creator 插件。在「自动化测试」选择「Creator 构建测试」和「Builder 平台构建」，填写安装、版本和工程，再点击「获取用例」。平台 ID 留空时获取全部已发现平台，填写时按所选 ID 读取。动态目录和建议草稿来自该工程的真实 Builder 表单。清空本项取值后可以单独添加 MD5 并选择关闭，保存个人集合会保留字段目录、修订和布尔选值。

手工构建页的「添加版本」可在同一轮选择多个 Creator 2.x 或 3.x 工程。逐项点击「获取此版本用例」后，各版本的目录和选值独立保存，获取阶段保持零构建。切换版本时断开当前连接并保留窗口，回到原版本时复核进程、版本和工程后重连。预览确认后，按版本项顺序和项内组合顺序串行构建，原生任务与产物证据按其版本项归档。整轮结束后回收本轮已使用且确认空闲的窗口。现场归属待确认时，执行器暂停新派发。

每个平台的字段按 Builder schema 显示为「公共配置」和「平台专属配置」。同一平台跨两组选值仍提交一次构建。「沿用当前配置构建」是独立选项。已保存的无分组用例可以继续编辑和执行。

Creator 3.x 微信小游戏的主包压缩按实际菜单提供候选。「Zip」由 Builder 自动开启主包远程设置，「小游戏分包」自动关闭。QA 可以只选压缩模式，结果会带出联动后的保存值和原生任务参数。

华为 AGC 可通过本轮测试目标的 `agcServiceConfigPath` 提供本机 JSON 文件绝对路径。预览把可选材料提示放在对应构建项或组合内。执行时先沿用 Builder 已接受的工程配置，缺少可用的补充文件时由 Builder 原生校验。确需导入时，先完成所选用例的预检，再通过 Builder 导入并核对工程内的目标文件。需要覆盖未通过校验的现有文件时，目标还须明确设置 `replaceAgcServiceConfig: true`。导入结果在执行详情的「华为 AGC 服务配置文件」检查中查看。

`configureAndroidTools` 准备动作分项检查和保存 SDK、NDK 路径。已确认的 SDK 路径变更会刷新受影响的 Builder 表单。写入结果不明时，依赖这一配置的平台等待 Creator 路径回读，其他平台继续沿用既有检查。

点击「预览执行计划」核对所选平台和提交数，再点击「开始执行」。准备完成后释放 Playwright 连接，执行时由接入器再次核验会话。未编组的集合按每个平台一个成员执行。工作台输出目录中的 `creator-build/<任务编号>/` 保存 `task.json`、`record.json` 和已取得的执行记录。

执行组合按 QA 保存的顺序串行构建。同一组的成员共享平台、原生任务和产物，相同字段的目标值须一致。同一平台可以建立多个不同组合。成员字段核对按实例编号归档，每组的原始记录保存在 `groups/<组合编号>/builder-result.json`。

对已识别的入口文件，执行器在派发下一组前按原生任务保存快照，并记录原路径、大小和 SHA-256。Web 保存 `index.html`，支付宝保存 `game.json`，AGC 由各代 Creator 适配器分别定位 Gradle 配置。Creator 2.x 的 Android、iOS、macOS 补充保留 `main.js`，微信和抖音开放数据域补充保留 `index.js`。补充入口缺失时显示待确认并保留原生任务结论。

### 版本接入

选择「版本接入」可编排 Creator 2.x 和 3.x 的有序队列。Dashboard 支持读取安装列表、登记安装和在指定的新路径创建 Hello World 或 GI 工程。直启使用已有工程。每项选择接入后等待、关闭或交给 QA，全程零构建。

预设「交给 QA 后自动继续」时，执行器确认窗口交接成功后接入下一项。QA 在启动中或等待处置时主动请求接手，会暂停后续派发。身份核验和交接完成后，QA 可点「继续队列」或「结束本轮」。交接状态不明时保留现场，停止后续派发。等待处置时可断开、重连和关闭当前窗口。任务归档以版本项编号关联身份、进程、处置及关键事件。重启后通过历史记录回看，实时控制权只由持有会话的执行器提供。

工作台可导出受阻时的预检报告。任务详情可以查看逐项时间线，队列结束后可导出本轮记录。仍在执行、等待接手或异常退出而只剩状态快照时，可导出队列状态报告。快照保留最近一次落盘时的进度和已确认的处置，重启后显示为最后记录，现场待核实。
