# OpenCode Change History

[English](./README.md) · 简体中文

查看 [OpenCode](https://opencode.ai/) 当前终端会话中已记录的文件变更，包括逐文件统计、修改历史和 Diff。

**No Git. No Snapshots. No Extra Storage.** 变更历史根据 OpenCode 已有的会话记录在内存中生成，也适用于非 Git 项目。

## 核心特性

- **Changes** 侧边栏展示累计行数、增删行比例和可折叠的文件树。
- **Change history** 弹窗展示逐文件时间线、原生统一格式 Diff、整文件覆盖时的重建 Diff，以及有明确标记的局部预览。
- 随 OpenCode 记录工具结果而更新，支持手动刷新，以及暂存撤销、重做和提交撤销。
- 支持 OpenCode V2 原生工具结果，以及迁移到 V2 后可识别的 V1 工具记录。

## 界面展示

| 位置 | 展示内容 |
| --- | --- |
| 会话侧边栏 → **Changes** | 会话累计统计和有变更记录的文件。会话目录外的文件归入 **Other files**。 |
| 宽终端中的 **Change history** | 左侧是文件列表，右侧是所选文件的编号时间线和 Diff。可拖动分隔线调整列表宽度。 |
| 窄终端中的 **Change history** | 每次显示一个区域。打开文件查看时间线和 Diff，再通过 **‹ Files** 返回。 |

## 从 npm 安装

请使用本版本的兼容目标 **OpenCode CLI v2.4.2**。运行以下命令安装：

```sh
opencode plugin add opencode-change-history@latest
```

也可以在 `~/.config/opencode/cli.json`（或 `$XDG_CONFIG_HOME/opencode/cli.json`）中加入同一配置项，保留已有设置：

```json
{
  "plugins": ["opencode-change-history@latest"]
}
```

OpenCode 会安装 npm 包并加载它的 `./tui` TSX 入口。这是一个纯 TUI 插件，应配置在 `cli.json` 中。无需全局安装 npm 包、启动额外服务或执行构建。OpenCode 会监听 `cli.json`，需要时可用 `/reload` 强制重新加载。

## 使用方法

1. 打开或创建会话，显示会话侧边栏即可看到 **Changes**。
2. 点击 **View details ›**、输入 `/changes`，或在命令面板选择 **Session change history**。快捷键为 `<leader>` 后按 `h`（默认 Leader 为 `Ctrl+X`）。点击侧边栏里的文件可直接打开它的最新修改记录。
3. 使用 `Tab` / `Shift+Tab` 切换焦点。在文件列表中用方向键浏览、`Enter` 打开文件、`v` 切换树形／平铺视图、`s` 切换排序。在时间线中点击编号，或用 `←` / `→` 和 `Home` / `End` 切换记录。在 Diff 中用方向键滚动。`Page Up` / `Page Down` 在文件列表有焦点时滚动列表，其他情况下滚动 Diff。按 `r` 刷新，按 `Esc` 关闭弹窗。

## 更新

安装示例使用 `@latest`，由 OpenCode 管理更新。如果在 `cli.json` 中固定了版本，请将其替换为更新且兼容的版本。参阅 [OpenCode 插件文档](https://opencode.ai/docs/plugins#manage)。

## 禁用或卸载

- **暂时禁用：**在 `cli.json` 中的安装项后面加入 `"-opencode-change-history"`。删除禁用项即可恢复。
- **卸载：**从 `cli.json` 中删除安装项和禁用项；或运行 `opencode plugin remove opencode-change-history@latest`（如果安装时使用了其他版本标识，请替换成实际使用的标识），再删除可能存在的禁用项。OpenCode 可能保留自己的包缓存和界面偏好，原有会话历史也仍保留在 OpenCode 中。

## 工作原理

插件通过 OpenCode V2 的公开客户端分页读取当前会话消息，从工具的成功结果中提取文件操作，在内存中汇总。工具完成事件会触发增量更新。切换会话会释放上一会话的内存历史；重连或手动刷新会从 OpenCode 重新读取。

汇总过程中，插件按路径在内存中维护文本基线。成功的 `write` 调用提供提交的完整文本；已记录的 `edit`、`patch`、`apply_patch` Diff 会在严格校验上下文后更新基线。当 `write` 覆盖文件且没有原生 Diff 时，插件比较保存的基线与新文本，并将生成的 Diff 标记为 **Reconstructed**。原生 Diff 始终优先，并且不会同时重复计入重建统计。补丁校验失败、内容截断、未知修改或检测到格式化时，插件会丢弃基线，而不是生成看似精确的结果。

插件不通过 Git、快照、工作目录或 OpenCode 数据库重建变更。安装缓存由 OpenCode 管理，拖动分隔线时 OpenCode 会保存宽度偏好。插件不会单独存储变更历史。

## 变更统计规则

- 统计的是历史修改量。先新增 10 行、随后删除同样的 10 行，累计为 **+10 / −10**。
- 成功的 `edit`、`patch`、`write`、迁移后的 `apply_patch`，以及 Code Mode `execute` 等提供明确文件变更元数据的工具，均可提供统计依据。失败或未完成的调用、没有结构化文件变更结果的 Shell 命令不计入。
- 已知的原生行数计入确认统计。`?` 表示行数不完整；某一方向完全未知时可能省略。比例条仅使用已知行数。
- `~` 表示显示值含有根据已确认成功的 `write` 创建所提交文本推算的新增行数，或根据整文件覆盖重建出的行数。这些值不计入确认统计；汇总区域会单独显示重建操作的数量。
- **Reconstructed** 表示插件使用此前会话记录中的可信内存基线与新写入文本进行比较，Diff 和行数是推导结果而非原生数据。**No Changes** 表示已确认操作没有改变文本。**Partial** 表示缺少完整 Diff 或行数，**Counts unknown** 表示无法可靠比较。从工具输入生成的预览会明确标记，不能用于确认变更。
- 暂存撤销会隐藏受影响的历史，重做后恢复。提交撤销后，OpenCode 已删除的消息不再产生历史记录。分支显示 OpenCode 复制过来的历史；子代理的变更显示在各自会话中。

## 已知限制

- 未被当前会话工具记录的编辑不可见。无法重建没有元数据的 Shell 变更，也无法重建工具报错前留下的文件变更。
- 重建需要可信基线：一个内容完整的成功 `write`，或能够严格应用的已记录 edit/patch Diff。若会话从一次覆盖写入开始，这次覆盖没有基线；后续完整写入会重新建立基线。
- 重建行数依据提交的写入文本和已记录 Diff。如果 OpenCode 在写入后执行了格式化但没有记录该事实，重建结果可能与格式化后的文件不同。
- 超过内存 Diff 编辑上限的超大整文件重写会保持 `Counts unknown`，不会生成近似行数。
- Code Mode 对记录数量和补丁大小有限制。没有内容的 `write` 记录（例如输入被截断）不会作为基线。
- 路径按词法归一化，无法事后解析未记录的工作目录、符号链接及跨环境别名。记录了来源和目标的移动归在目标路径下。

## 兼容版本

本版本面向 **OpenCode CLI v2.4.2**（OpenCode V2、OpenTUI 0.9.9、Solid 1.9.17）。本次发布验证不覆盖其他 OpenCode 版本或平台。OpenCode V1 不能作为宿主，本包也不提供桌面端或网页端界面。

## 本地开发与测试

在仓库根目录使用 Bun 1.4.2、Node.js/npm 和 `tar`：

```sh
bun install --frozen-lockfile
bun test
bun run check
npm pack --dry-run
archive=$(npm pack)
node scripts/check-package.mjs "$archive"
```

如需在单次启动中加载源码，从要打开的项目目录执行以下命令，并将示例路径替换为插件仓库的绝对路径：

```sh
OPENCODE_CLI_CONFIG_CONTENT='{"plugins":["/absolute/path/to/opencode-change-history"]}' opencode
```

`src/core/` 的解析器处理会话消息和工具结果，不导入 SDK 或 TUI 运行时。`src/session-history.ts` 接入 SDK，`src/tui.tsx` 注册侧边栏和弹窗命令。参阅 [OpenCode TUI 插件开发文档](https://opencode.ai/docs/build/plugins/cli)和[变更日志](./CHANGELOG.zh-CN.md)。

## 许可证

[MIT](./LICENSE)
