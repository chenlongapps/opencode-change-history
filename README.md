# OpenCode Change History

一个轻量级的 OpenCode 会话文件变更历史插件。

基于 OpenCode 原生会话记录，解析 AI 在当前会话中产生的文件修改操作，并以文件列表、变更统计和 Diff 历史的形式进行展示。

**No Git. No Snapshots. No Extra Storage.**

## 项目简介

传统 Git Diff 关注文件系统的实际变化，而 OpenCode Change History 关注 AI 在当前会话中执行过的文件修改操作。

插件直接读取 OpenCode 已有的会话消息和工具调用记录，不依赖 Git，不创建文件快照，也不需要监听文件系统。

即使项目不是 Git 仓库，或者文件已经被其他会话修改、移动、删除，仍然可以查看当前会话中已经记录的历史变更。

## 安装与使用

验证版本：**OpenCode CLI v2.4.2**。开发和测试需要 Bun。

1. 在本插件目录运行 `bun install --frozen-lockfile`。
2. 从要打开的项目目录运行以下命令，将示例路径替换成插件目录的绝对路径。配置只对这次启动生效。

   ```sh
   OPENCODE_CLI_CONFIG_CONTENT='{"plugins":["/absolute/path/to/opencode-change-history"]}' opencode
   ```

3. 打开现有会话或开始新会话。侧边栏的 **Changes** 显示累计统计、已知增删行的比例和所有已记录变更的文件。点击目录可展开或折叠，工作目录外的文件归在 **Other files**，统计中的 `?` 表示行数不完整，`~` 表示包含由 `write` 提交内容推算的估算值。点击 **View details ›** 打开居中的 **Change history** 弹窗，点击文件则直接查看该文件的最新 Diff。也可按 `Ctrl+X` 再按 `H`（跟随 OpenCode 的 Leader 键设置）、输入 `/changes`，或在命令面板选择 **Session change history**。

宽终端左侧显示文件树，右侧通过横向编号切换历史，下面始终是当前记录的 Diff。窄终端可点击详情中的 **‹ Files** 返回文件列表，并用 `Enter` 或点击文件查看详情。`Tab` / `Shift+Tab` 在文件、历史和 Diff 之间切换焦点：文件区用 `↑` / `↓` 选择，用 `←` / `→` 折叠、展开或进入目录；历史区可点击编号，或用 `←` / `→` 切换、`Home` / `End` 跳到首尾。Diff 默认不换行，聚焦后可用方向键滚动。`Page Up` / `Page Down` 滚动当前可读区域，`v` 切换树形／平铺，`s` 切换排序，`r` 刷新，`Esc` 关闭弹窗。工作目录之外的文件归入默认折叠的 **External files**。打开文件时默认选中最新记录；刷新时只要当前记录仍存在，就保留选中项和 Diff 阅读位置。

如需分发，可运行 `npm pack`。解包后将上面的配置指向解包目录即可加载。OpenCode 从包的 `./tui` 导出加载 TSX，无需单独启动服务或运行编译后的程序。

## 工作原理

```text
OpenCode Session
       │
       ▼
Messages & Tool Calls
       │
       ▼
Change Parser
       │
       ▼
In-memory Aggregation
       │
       ▼
Change History UI
```

插件通过 `ui.router.current()` 识别当前会话，通过 V2 Promise SDK 的 `client.message.list()` 分页读取原生消息。首次打开或重新进入会话时读取完整历史；`session.tool.success` / `session.tool.failed` 到达后，只补读新消息和相应的助手消息。切换会话会取消旧读取、取消事件订阅并释放内存记录。断线重连、提交撤销或手动刷新时会重新读取原生历史。

- `edit`、`patch` 优先采用成功结果中的 `metadata.files`；也识别从 V1 迁移到 V2 的 `edit`、`write` 和 `apply_patch` 元数据。
- `write` 的 V2 结果区分创建和覆盖，但不附带 Diff。可预览创建时提交的文本，并用 `~` 显示由提交内容推算的估算新增行数；估算值不计入确认统计，`Partial` 仍会标记该操作不完整。没有旧内容的覆盖只记录操作。
- Code Mode 的 `execute` 使用 OpenCode 自带的 `metadata.files` 变更收集器。其他工具可通过同类明确的逐文件变更元数据被识别。
- 失败、中断和未完成的工具调用不计入统计。没有结构化文件变更证据的 Bash/Shell 调用不计入。
- 缺少结果 Diff 时，能从明确输入提取的片段标为局部预览。只有确认创建成功的 `write` 会根据提交内容附带 `~` 估算新增行数；估算值不会进入确认统计，片段本身的行数也不会当作实际增删行数。原生 Diff 使用 OpenTUI 渲染。

## 变更统计

本项目统计的是历史修改量，而不是文件的最终净变化量。

例如，AI 在一次会话中新增 10 行代码，随后删除这 10 行代码：

| 统计方式 | 新增 | 删除 |
|---|---:|---:|
| Change History | 10 | 10 |
| 最终净变化 | 0 | 0 |

确认累计值只对已知行数求和：`+12` 表示记录中已知新增 12 行；显示中的 `~` 表示该数字包含由 `write` 提交内容推算的估算值，估算值不进入确认累计；某一方向完全未知且没有估算时省略该方向的数字。`Partial` 和不完整记录数单独显示，缺少完整 Diff 或行数的操作都计入该数量。文件被移动、删除或在其他会话中改动时，历史记录保持原样。

### 撤销、分支与路径

- OpenCode **暂存撤销**时，视图与会话一样隐藏撤销边界及其后的消息；清除暂存撤销（重做）会恢复这些记录。**提交撤销**后，被原生会话删除的消息不再可见。
- 分支显示 OpenCode 已复制到分支会话的历史。子代理的修改留在子代理自己的会话；进入该会话即可查看。
- 相对路径按记录中的会话位置及成功的 `cd` 结果解析，显示时优先使用相对于当前会话根目录的路径。跨路径移动归在目标路径下，详情显示来源。路径是词法归一化的；没有记录的历史工作目录、符号链接及跨环境别名无法还原。
- Code Mode 收集器有记录数量和补丁大小上限。失败工具可能在报错前已经触及文件；没有成功记录的操作不计入。

## 开发与验证

```sh
bun install --frozen-lockfile
bun test
bun run build
npm pack --dry-run
```

`src/core/` 只处理会话消息和工具数据；`src/session-history.ts` 接入 SDK；`src/tui.tsx` 注册侧边栏和命令，并通过原生 Dialog API 打开历史记录。测试样本使用 v2.4.2 公共 SDK 的消息和事件类型；历史数据包括原生 V2 工具结果和 V1 迁移结果。

接口依据：[TUI 插件](https://opencode.ai/docs/build/plugins/cli) · [JavaScript SDK](https://opencode.ai/docs/build/client) · [v2.4.2 消息分页](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/server/src/handlers/message.ts) · [工具实现](https://github.com/anomalyco/opencode/tree/v2.4.2/packages/core/src/tool/plugin) · [事件协议](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/schema/src/session-event.ts) · [撤销投影与分支复制](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/session/projector.ts)。

## License

[MIT](LICENSE)
