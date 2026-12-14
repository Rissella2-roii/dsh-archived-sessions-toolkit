# dsh-archived-sessions-toolkit

查看已归档的 DeepSeek Harness 对话，并把不再需要的对话从磁盘彻底删除。

Browse archived DeepSeek Harness conversations and delete one permanently — straight from the conversation menu.

![The archived list and the conversation menu delete row](docs/preview.svg)

## 功能 · What it does

| 入口 · Where | 行为 · Behaviour |
|---|---|
| 对话行的「...」菜单 / 右键菜单**末尾** | 新增红色的 **「彻底删除会话」**：先确认，再从磁盘删除该对话 |
| 侧栏底部（设置按钮旁） | 新增 **「已归档」** 按钮（带数量）：列出全部已归档对话，每行可 **恢复** 或 **彻底删除** |

英文界面下分别是 **Delete conversation permanently** 与 **Archived**。

「彻底删除」实际删除的东西：该对话在 `<DSH_HOME>/sessions/` 下的整个会话目录（日志、租约、历史格式文件）、归档/置顶/工作区归属记账、投影缓存条目，并通知界面刷新会话列表。**共享附件（按内容哈希）保留**，其他插件自己的每会话数据（如回滚快照）不动。

## 安装 · Install

- **插件市场**：在 DSH 的「插件」页搜索 `dsh-archived-sessions-toolkit`。
- **本地目录 / 压缩包**：解压本仓库（或 ZIP），在 DSH 里打开 **设置 → 插件 → 添加插件**，选择解压后的文件夹（其中含 `package.json`）。
- **npm**（若已发布）：`dsh plugin add dsh-archived-sessions-toolkit`。

要求 · Requires：DSH `>= 0.2.2-rc.1 < 0.3.0`（Desktop 与 Web GUI 均可）。

## 注意 · Cautions

- **彻底删除不可恢复**，没有回收站或撤销。
- **运行中的对话不能删除**：仍有回合、后台任务、子代理或定时提醒时会拒绝，请先停止。
- 删除后，该对话留下的归档/置顶标记会在下次启动时自动清理。
- 插件只读写本机会话存储，不联网、不收集数据、不读取凭据。

## 实现 · How it works

- **Host half**（`index.js`）：注册一条 HTTP 路由 `POST /plugins/dsh-archived-sessions-toolkit/delete`。每条路由在入口先调用 `ctx.connection.requestRejection(req)`，由 DSH 宿主校验来源与浏览器会话，拒绝非同源或未认证请求（宿主不提供该能力时同样拒绝，不会放行）。随后通过 `ctx.sessionPersistence.stat()` 拿到该对话的存储位置，校验目标目录里只有会话产物（日志 / 租约 / 迁移临时文件）后整目录删除，再清理 Workspace 记账（`detachSession`、`unarchiveSession`、`unpinSession`）、投影缓存，并发出 `api-session/removed`。
- **Client half**（`client.js`）：浏览器动态模块。用 `ctx.contextMenus` 加菜单项、`sidebar.footer.action` 加侧栏按钮、`shell.overlay` 放确认框与列表；自绘样式，不导入任何 Harness 客户端包。

## License

MIT
