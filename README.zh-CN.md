<h1 align="center">OpenCode Change History</h1>

<p align="center">在 OpenCode 终端中查看当前会话记录的文件变更、修改历史与 Diff。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/opencode-change-history"><img alt="npm 版本" src="https://img.shields.io/npm/v/opencode-change-history?style=flat-square&logo=npm" /></a>
  <a href="https://www.npmjs.com/package/opencode-change-history"><img alt="npm 月下载量" src="https://img.shields.io/npm/dm/opencode-change-history?style=flat-square" /></a>
  <a href="https://opencode.ai/"><img alt="OpenCode 2" src="https://img.shields.io/badge/OpenCode-2-5A67D8?style=flat-square" /></a>
  <a href="https://github.com/chenlongapps/opencode-change-history/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/chenlongapps/opencode-change-history/ci.yml?style=flat-square&branch=main&label=ci" /></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-yellow?style=flat-square" /></a>
</p>

<p align="center">
  <a href="./README.md">English</a> |
  <strong>简体中文</strong>
</p>

[![OpenCode Change History 插件预览](https://raw.githubusercontent.com/chenlongapps/opencode-change-history/main/docs/assets/opencode-change-history-preview.webp)](https://www.npmjs.com/package/opencode-change-history)

### 安装

需要 **OpenCode 2**。运行以下命令安装：

```sh
opencode plugin add opencode-change-history@latest
```

### 项目简介

**OpenCode Change History** 展示 OpenCode 当前终端会话中已记录的文件操作，包括逐文件统计、修改时间线和 Diff。

**无需 Git、快照或额外存储。** 插件根据 OpenCode 已有的会话记录在内存中生成历史，也适用于非 Git 项目。

### 主要特点

- **Changes 侧边栏：** 查看累计写入／移除行数、增删比例和可折叠文件树。新变更到达时统计随之更新，刚修改的文件会短暂高亮。
- **逐文件修改历史：** 浏览编号时间线、原生统一格式 Diff、完整写入量、重建的 edit/patch Diff、子代理变更及明确标记的局部预览。
- **会话同步：** 随 OpenCode 记录工具结果而更新；支持手动刷新、暂存撤销、重做和提交撤销。
- **OpenCode V2：** 读取 V2 原生工具结果，以及迁移到 V2 后可识别的 V1 工具记录。

---

### 快速上手

1. **查看变更：** 打开或创建会话，并显示会话侧边栏，即可在 **Changes** 面板查看累计统计和有变更记录的文件。
2. **打开历史：** 点击侧边栏的 **Changes** 标题、输入 `/changes`、在命令面板选择 **Session change history**，或点击侧边栏文件直接打开它的最新修改记录。快捷键为 `<leader>` 后按 `h`（默认 Leader 为 `Ctrl+X`）。
3. **浏览修改：** 使用 `Tab` / `Shift+Tab` 切换焦点。在文件列表中使用方向键、`Enter`、`v`（树形／平铺视图）和 `s`（排序）。在时间线中点击修改记录，或用 `←` / `→` 和 `Home` / `End`。用方向键滚动 Diff；文件列表有焦点时，`Page Up` / `Page Down` 滚动列表，否则滚动 Diff。按 `r` 刷新，按 `Esc` 关闭弹窗。

精确统计口径与边界情况见下文的[变更统计规则](#变更统计规则)、[子代理变更历史](#子代理变更历史)和[已知限制](#已知限制)。

### 其他安装方式

也可直接将这个纯 TUI 插件加入 `~/.config/opencode/cli.json`（或 `$XDG_CONFIG_HOME/opencode/cli.json`）的 `plugins`，并保留已有设置：

```json
{
  "plugins": ["opencode-change-history@latest"]
}
```

OpenCode 会安装 npm 包并加载它的 `./tui` TSX 入口。无需全局安装 npm 包、启动额外服务或执行构建。OpenCode 会监听 `cli.json`，需要时可用 `/reload` 强制重新加载。

### 界面展示

| 位置 | 展示内容 |
| --- | --- |
| 会话侧边栏 → **Changes** | 会话累计统计和有变更记录的文件。会话目录外的文件归入 **Other files**。 |
| 宽终端中的 **Change history** | 左侧是文件列表，右侧是所选文件的编号时间线和 Diff。可拖动分隔线调整列表宽度。 |
| 窄终端中的 **Change history** | 每次显示一个区域。打开文件查看时间线和 Diff，再通过 **‹ Files** 返回。 |

**Changes** 侧边栏和 **Change history** 的树形／平铺列表在文件行最右侧显示该路径最近一次已记录的操作，文件夹不显示标识。时间线中的每条记录显示各自的操作类型。标识反映的是已记录的操作，不代表文件的当前状态或整个会话的净变化。

| 标识 | 已记录的操作 |
| --- | --- |
| `A` | 新建 |
| `M` | 修改 |
| `D` | 删除 |
| `R` | 重命名／移动 |
| `W` | 写入，记录无法确认是新建还是覆盖 |
| `?` | 操作类型未知（仅用于操作列） |

### 更新

安装示例使用 `@latest`，由 OpenCode 管理更新。如果在 `cli.json` 中固定了版本，请将其替换为更新且兼容的版本。参阅 [OpenCode 插件文档](https://opencode.ai/docs/plugins#manage)。

### 禁用或卸载

- **暂时禁用：** 在 `cli.json` 的安装项后面加入 `"-opencode-change-history"`。删除禁用项即可恢复。
- **卸载：** 从 `cli.json` 中删除安装项和禁用项；或运行 `opencode plugin remove opencode-change-history@latest`（如果安装时使用了其他版本标识，请替换成实际使用的标识），再删除可能存在的禁用项。OpenCode 可能保留自己的包缓存和界面偏好，原有会话历史也仍保留在 OpenCode 中。

## 工作原理

插件通过 OpenCode V2 的公开客户端分页读取当前会话消息，从工具的成功结果中提取文件操作和经过验证的 Read 结果，在内存中汇总。工具完成事件会触发增量更新。切换会话会释放上一会话的内存历史；重连或手动刷新会从 OpenCode 重新读取。

本项目统计的是**操作写入量**，不是文件首尾版本之间的净变化：

- 成功的 `write` 按提交内容的完整行数计入“写入”。新建和覆盖都计全量，因为这就是该操作写入的内容。
- `edit` 按替换实际新增/删除的行数计入。
- `patch` / `apply_patch` 按 chunk 中的 `+` / `-` 行数计入，支持同一路径重复修改、移动与空文件创建。
- 删除操作在原生 Diff 或已验证的旧状态可用时，按删除行数计入。

完整 `write` 输入是写入量的主要证据。完整 `Read` 仍用于为 `edit` / `patch` 提供重放基线，并在可用时提供与旧文件的对比。插件识别两种 Read 格式：迁移记录中的 `display` 行范围元数据，以及 V2 带行号输出（用请求的 `offset`/`limit` 校验完整性）。返回行数恰好用满 `limit` 的 Read 按部分文件处理，不会冒充完整基线。

后续完整 `Read` 可以验证文件状态，引擎因此能反向重放可逆的 edit/patch。若 `Read` 与无法验证的重放链冲突，会报告 `baseline_conflict`；写入量不会因此被改写。

Diff 使用带资源预算的线性空间 Myers 算法。整文件完全不同的重写会走精确快速路径。预算耗尽时会生成合法的粗略 Diff，并将行数标记为近似（`~`）和原因 `diff_budget_exceeded`；降级结果绝不会冒充精确值。CRLF、空文件、末尾换行、重复文本和大文件均有明确处理。

`write` 的展示是 **Full write**（新建时为 **New file**）：把提交的完整内容显示为全 `+` 块，而不是与旧文件的对比。若存在已验证的旧状态，引擎仍保留旧文件对比能力，但不会改变操作写入量。

源码审计、状态模型、原因码与剩余上游限制见 [`docs/reconstruction-audit.md`](./docs/reconstruction-audit.md)。

插件不通过 Git、快照、工作目录或 OpenCode 数据库重建变更。安装缓存由 OpenCode 管理，拖动分隔线时 OpenCode 会保存宽度偏好。插件不会单独存储变更历史。

### 开发诊断

设置 `OPENCODE_CHANGE_HISTORY_DEBUG=1` 后，会输出重建汇总和不完整记录，附带 `baseline_conflict`、`concurrent_file_activity`、`diff_budget_exceeded` 等原因码。同步日志会标明根会话和受影响的会话 ID、发现或加载失败及重试次数、可能的事件序号跳跃、重连，以及资源上限导致的统计不完整。序号跳跃也可能来自 OpenCode 未公开的事件。日志不包含提示词、工具输出或文件内容。

## 变更统计规则

- **`+` 表示写入行数**，不是首尾版本之间的净新增。`write` 统计提交的完整内容；`edit`/`patch` 统计新增行。重复写入相同内容会再次计入，因为那是一次新的写入操作。
- **`-` 表示移除行数**，来自 `edit`、`patch` 和删除操作。整文件 `write` 计入 `-0`，因为该视图不声称知道旧文件的 delta。
- 统计的是历史操作量。先新增 10 行、随后删除同样的 10 行，累计为 **+10 / −10**。
- 成功的 `edit`、`patch`、`write`、迁移后的 `apply_patch`，以及 Code Mode `execute` 等提供明确文件变更元数据的工具，均可提供统计依据。失败或未完成的调用不计入。[推断的 Shell 文件操作](#shell-文件操作)在会话证据足够时也计入显示行数。
- 精确行数来自完整的结构化工具输入、原生已记录数据，或作为统计口径的已验证前后状态。edit/patch 的 **Reconstructed** 行数是精确的，不再显示 `~`。
- `~` 只用于真正近似的结果，例如截断的写入内容，或资源预算耗尽后的粗略 Diff。
- 未知行数留空，不按零处理，也不影响其他已知数字。文件列表、汇总和进度条统一使用精确行数（含已验证的重建结果）、推断行数与估算行数之和。只有估算值带 `~`。**Change history** 头部会合并说明推断来源和统计缺口，例如 **11 inferred · 1 uncounted** 表示 11 条推断操作，其中 1 条行数未知；**Changes** 侧边栏只保留状态行，不再重复这些诊断。
- **No Changes** 表示已确认操作没有写入任何文本；空 `write` 显示为 **Empty file write**。同内容覆盖在操作写入量语义下仍然是一次完整写入。
- 预览不完整时行数仍可能完整。预览截断在详情中说明，原生数据缺失、基线冲突等仍在 **Change history** 头部提示。
- 暂存撤销会隐藏受影响的历史，重做后恢复，**Change history** 头部会说明这一状态。提交撤销后，OpenCode 已删除的消息不再产生历史记录。分支显示 OpenCode 复制过来的历史。

## Shell 文件操作

**Changes** 和 **Change history** 可显示 AI 通过 V2 `shell` 或迁移后的 `bash` 工具完成的文件操作。详情标记为 **Shell · Inferred**，不显示完整命令。推断行数与精确行数在内部单独统计。

- **删除**按完整且仍有效的旧内容计算全部行数。写入 10 行后删除显示 `+10 -10 D`。预览最多显示前 100 行，不影响行数计算。
- **移动**本身不增加行数。已知目标为现有文件时，比较源和目标的完整内容，统计覆盖带来的变化。
- **复制**到确认不存在的目标时，按完整源文件行数计算新增。覆盖已有文件时，比较双方的完整内容。无法确定目标此前是否存在时显示 `W`，行数留空。内容缺失或无法可靠比较时也留空。

复制和移动继承的内容可用于后续 Shell 行数推断，包括能够重放的编辑之后。这些内容不会成为已验证基线，也不会用于计算原生编辑的精确行数。复制保留源文件的原有基线。

| 命令 | 支持参数 | 识别条件 |
| --- | --- | --- |
| `rm` | `-f`、`-v` | 支持多个明确路径。使用 `-f` 时，每个路径都需要先前的文件存在证据或匹配的详细删除输出。 |
| `git rm` | `-f`、`-q` | 每个路径都需要先前的文件存在证据或匹配的删除输出。 |
| `mv`、`git mv` | `-f`、`-v`，普通 `mv` 另支持 `-T` | 单一来源和明确目标，且有证据说明源或目标是文件。移动记录显示在目标路径下（`R`）。 |
| `cp` | `-f`、`-p`、`-v`、`-T` | 单一来源和明确目标。按已有证据区分新建（`A`）和覆盖（`M`），无法确定目标先前是否存在时显示 `W`。 |

参数放在路径之前，短参数可组合，按命令支持对应的 `--force`、`--verbose`、`--quiet` 和 `--no-target-directory`。可用 `--` 分隔以短横线开头的文件名。支持单引号、双引号和字面转义。POSIX 相对路径按调用的 `workdir` 或当时的会话工作目录解析。

单凭 `mv old.ts new.ts` 或 `cp a.ts b.ts` 成功，仍无法排除目标是目录。插件会检查此前目标为文件或不存在的证据、目标下次被读取或编辑的记录、`-T` 或匹配的详细输出，不根据扩展名猜测。详细输出仅匹配常见英文格式。同一会话稍后记录的 `ls -la` 或 `ls -al` 长格式清单也可以确认目标路径是普通文件。仅使用可识别的格式，不根据缺失的条目推断删除。

OpenCode 2.6.7 对无输出的成功命令可能返回 `(no output, exit code 0)`，插件仍要求 `metadata.exit` 为数字零。开启 `OPENCODE_CHANGE_HISTORY_DEBUG=1` 后，`shell_skipped` 会记录调用标识、处理阶段和原因码，例如 `unexpected_output`、`ambiguous_target` 和 `missing_file_evidence`，不包含参数、路径或工具输出。

[V2 工具](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/tool/plugin/shell.ts)必须已完成且[记录的退出码](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/shell/result.ts)为零。同一次调用优先采用原生变更。跳过后台、中断、截断、交互、递归、试运行、`git rm --cached`、展开、管道、重定向和复合命令。不处理用户手动 Shell 消息和非 POSIX 语法。插件不会执行或重放命令。未记录的改动可能导致先前证据过时。

## 子代理变更历史

- **Changes** 侧边栏与 **Change history** 弹窗统一汇总所选会话及其所有后代，每个会话只计一次。插件通过 `session.list({ parentID })` 逐页发现后代，并接收 `session.created`，不用等工具返回。原生 `subagent` 和旧版 `task` 记录用来关联发起轮次，也可补充发现旧记录中的子会话。
- 各会话分别维护消息游标、工作目录历史和撤销边界。实时事件只刷新受影响的会话；服务重连或手动刷新时会重新核对整棵树。子会话加载失败会重试，其他会话的已确认结果仍然可见。运行取消或失败前已确认成功的文件操作仍会计入。
- 同一文件保留每个会话内的原始顺序。跨会话工具执行区间明确不重叠时，可以共享文件基线。区间重叠或顺序无法验证时，仍保留原生 Diff 和可独立确认的精确行数；需要猜测文件状态的 Diff 或行数不会生成。

## 已知限制

- OpenCode 不会为 `write` 记录原生 Diff。完整提交内容的写入量仍然精确，但若此前没有完整 `Read` 或 `write` 建立旧状态，就无法提供与旧文件的对比。
- 截断或缺失的写入内容无法给出精确全量。会按记录到的片段显示 `~`（估算），完全没有内容时留空。
- 格式化不会单独记录。写入量反映提交内容，不一定等于磁盘上格式化后的文件。后续完整 `Read` 可以证明格式化结果，但不会改写操作写入量。
- 未被当前会话工具记录的编辑不可见。未支持的 Shell 命令和工具报错前留下的文件变更可能造成历史缺失。后续 `Read` 与重放链冲突时会报告 `baseline_conflict`。
- 超大重写通常通过“完全不同”的快速路径获得精确结果。若部分重叠的重写耗尽 Diff 工作预算，行数会标记为 `~` 和原因 `diff_budget_exceeded`，不会冒充精确值。
- 返回行数用满请求 `limit` 的 Read 按部分文件处理，因为文件可能还有后续内容，不会作为完整基线。
- Code Mode 对记录数量和补丁大小有限制。子会话没有固定嵌套层数上限；单个视图最多缓存 512 个会话和 100,000 条消息，每次分页扫描最多 512 页。已删除的子会话会移除；无法访问的会话和触及的扫描上限会记入诊断日志。
- 父会话提交撤销时，OpenCode 可能保留子会话，但删除发起它的消息。插件看到撤销事件或仍缓存被删除的消息时，可以排除受影响的子会话操作。如果打开视图时关联消息已经被删除，剩余记录无法证明该子会话曾被撤销，它仍可能通过 `parentID` 出现在历史里。
- 路径按词法归一化，无法事后解析未记录的工作目录、符号链接及跨环境别名。记录了来源和目标的移动归在目标路径下。

## 兼容版本

本插件面向 **OpenCode 2 CLI**。原发布目标为 v2.4.2（OpenTUI 0.9.9）；另在 Linux x86-64 伪终端中实测了 v2.5.1（OpenTUI 0.9.13）和 v2.6.0（OpenTUI 0.9.18），Solid 均为 1.9.17。测试覆盖实时文件变更、Diff 弹窗、终端尺寸切换及重新打开已有会话。其他版本和平台未验证。OpenCode V1 不能作为宿主，本包也不提供桌面端或网页端界面。

子会话同步依据 v2.4.2 的[会话列表及游标实现](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/session.ts)、[原生子代理工具](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/core/src/tool/plugin/subagent.ts)和[会话事件结构](https://github.com/anomalyco/opencode/blob/v2.4.2/packages/schema/src/session-event.ts)，通过 `@opencode/client` 2.4.2 调用。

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

若要用真实记录验证公开 API，请指定运行中的 v2.4.2 或 v2.6.7 服务上一个已结束的父会话。测试会读取会话记录并监听原生事件，不修改会话：

```sh
OPENCODE_HISTORY_INTEGRATION_SESSION=ses_... OPENCODE_HISTORY_INTEGRATION_MIN_CHILDREN=10 \
  bun test tests/session-history.integration.test.ts
```

如需在单次启动中加载源码，从要打开的项目目录执行以下命令，并将示例路径替换为插件仓库的绝对路径：

```sh
OPENCODE_CLI_CONFIG_CONTENT='{"plugins":["/absolute/path/to/opencode-change-history"]}' opencode
```

`src/core/` 的解析器处理会话消息和工具结果，不导入 SDK 或 TUI 运行时。`src/session-history.ts` 接入 SDK，`src/tui.tsx` 注册侧边栏和弹窗命令。参阅 [OpenCode TUI 插件开发文档](https://opencode.ai/docs/build/plugins/cli)和[变更日志](./CHANGELOG.zh-CN.md)。

## 发布

运行 `bun run release [major|minor|patch|<version>]` 更新 `package.json` 和两份变更日志，使用 `--dry-run` 预览改动。版本变更进入 `main` 后，CI 安装依赖、运行测试和类型检查，并检查 npm 压缩包的内容。CI 成功后，Release 为同一个提交创建 `v<version>` 标签，通过 npm Trusted Publishing 发布 CI 验证过的原始压缩包，再创建 GitHub Release。稳定版使用 `latest`，预发布版使用 `next`。

CI 也会验证 Pull Request，但只有 `main` 推送触发且成功的 CI 运行会保留可发布的压缩包。如果推送没有改变版本，压缩包只供手动发布使用。

如需通过 Git 标签发布，请选择已通过 `main` 推送 CI 且产物仍可用的提交，推送指向该提交的 `v<version>` 标签。`<version>` 必须和该提交的 `package.json` 一致。

### 恢复失败的发布

如果原来的 Release 运行仍可用，可以选择 **Re-run failed jobs**。也可以在不改变版本的情况下启动一次新的 Release：

1. 找到原始 `main` 提交对应的成功 **CI** 运行，从页面 URL 末尾复制运行 ID。
2. 打开 **Actions → Release → Run workflow**，选择 **main**，填入该 ID。也可以运行 `gh workflow run release.yml --ref main -f ci_run_id=<run-id>`。
3. Release 会复用原始 CI 产物。已有标签须指向同一个提交；只有 npm 上的同版本压缩包字节完全一致时才会跳过发布；如果 GitHub Release 缺失，则会创建。

如果 CI 失败，请先解决 CI 问题再重试。如果 CI 产物已经过期或被删除，Release 会停止，不会使用重新打包的文件。恢复发布需要当前 CI 工作流生成的压缩包，并且必须在仓库的产物保留期限内进行。标签冲突、已存在 GitHub Release 草稿，或发布会让 `latest` 或 `next` 回退到较旧的版本时，Release 也会停止。

## 许可证

[MIT](./LICENSE)
