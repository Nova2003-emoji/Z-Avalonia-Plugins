# Z-Avalonia Plugins

面向 [ZCode Avalonia](https://github.com/Nova2003-emoji/Z-Avalonia) 与 [ZCode](https://github.com/zai-org/ZCode) 的独立插件市场仓库，专注于分发**轻量、零依赖、无 Webview** 的 **Skills**、**Commands**、**Subagents**、**Hooks** 与 **MCP Servers**。

A standalone, lightweight plugin marketplace for **ZCode Avalonia** and **ZCode CLI**, distributing zero-Webview **Skills**, **Commands**, **Subagents**, **Hooks**, and **MCP servers**.

---

## 快速接入（在 ZCode Avalonia 中使用）

1. 打开 ZCode Avalonia → 侧栏进入 **扩展中心** → **浏览插件市场**。
2. 在 **市场来源** 输入以下任意一种地址并点击 **添加市场**：
   - **GitHub 仓库简写（推荐，无需本地 Git）**：
     ```text
     Nova2003-emoji/Z-Avalonia-Plugins
     ```
   - **GitHub 完整地址**：
     ```text
     https://github.com/Nova2003-emoji/Z-Avalonia-Plugins
     ```
   - **本地调试路径**（克隆本仓库后）：直接填写本仓库目录路径。
3. 在插件市场列表中按需安装任意插件。

---

## 已收录插件

| 插件 ID | 名称 | 包含能力 | 说明 |
| --- | --- | --- | --- |
| `z-avalonia-dev-kit` | **Z-Avalonia 开发助手套件** | `skill` · `command` · `agent` | `.NET 10 NativeAOT` / `Avalonia 12` 工程规范检查技能、`/review-diff`、`/commit-msg` 与只读代码审查子代理 |
| `git-hygiene-toolkit` | **Git 卫生与安全规范套件** | `skill` · `command` · `hook` | 安全分支/工作树规范、`/release-notes`、`/clean-branches` 与拦截强推/敏感密钥的 `PreToolUse` 钩子 |
| `workspace-notes-mcp` | **项目便签与任务清单 MCP** | `mcp` · `skill` · `command` | 纯 Node.js 零依赖本地 stdio MCP 服务（读写项目内 `.zcode-notes.json`）及 `/todo` 命令 |
| `browser-harness-mcp` | **无头浏览器自动化 MCP** | `mcp` · `skill` · `command` | 零依赖本地 stdio MCP 服务，CDP 驱动真实无头浏览器（或纯 HTTP 静态引擎）做页面快照 / 点击 / 输入 / 控制台捕获 / 截图，及 `/browse` 命令 |

> [!NOTE]
> 所有插件均**零外部依赖、零云端遥测、零 Electron `<webview>` 页面**，开箱即用并可在 Windows / Linux / macOS 上直接安装。

---

## 关于 Z-Avalonia 原生客户端扩展

除本仓库分发的 Agent 插件（`Skills` / `Commands` / `Subagents` / `Hooks` / `MCP`）外，[ZCode Avalonia](https://github.com/Nova2003-emoji/Z-Avalonia) 还在客户端主程序内提供了 4 个 **C# / Avalonia 原生 UI 扩展**（因 `.NET 10 NativeAOT` 静态编译机制无法动态加载外部 `.dll` UI 程序集，因此内置于主程序并全部**默认未安装、零后台开销**）：

| 原生扩展 ID | 名称 | 说明 |
| --- | --- | --- |
| `zcode.client.system-monitor` | **系统资源监控** | 顶栏实时展示 CPU / 内存 / 存储 / 网络 / 温度胶囊，卸载后零采样 |
| `zcode.client.context-insights` | **上下文洞察** | 侧栏与命令面板展示 Token、模型分布与按日趋势洞察页 |
| `zcode.client.autonomous-decision` | **自主模式决策门控** | 结合硬规则与 `/v1/decisions` 决策模型自动审批安全操作、拦截高危越权 |
| `zcode.client.web-preview-studio` | **Web 预览工作室** | HTML Console / 运行时错误捕获一键发给 Agent，并提供本机 Dev Server 实时预览抽屉与内核/CDN/回收配置 |

在 ZCode Avalonia 的 **扩展中心 → 插件市场** 中，通过 **`Z-Avalonia 原生扩展`** 与 **`Z-Avalonia 插件库`** 筛选即可统一管理这两类扩展。

---

## 仓库目录结构

```text
Z-Avalonia-Plugins/
├── .claude-plugin/
│   └── marketplace.json            # 规范市场目录清单（权威来源）
├── marketplace.json                # 根目录同步副本（兼容直连 URL / 旧版加载器）
├── .github/workflows/
│   └── validate.yml                # 自动校验目录、插件清单、Hook 与 MCP 烟雾测试
├── scripts/
│   └── validate-marketplace.mjs    # 零依赖校验与同步脚本
├── plugins/
│   ├── z-avalonia-dev-kit/
│   ├── git-hygiene-toolkit/
│   ├── workspace-notes-mcp/
│   └── browser-harness-mcp/
├── CONTRIBUTING.md
└── LICENSE
```

---

## 本地校验与贡献

需要 Node.js 20+（零 `npm install`）：

```bash
# 校验全部清单、结构、隐私规则，并对 Hook 与 MCP 执行端到端烟雾测试
node scripts/validate-marketplace.mjs

# 修改 .claude-plugin/marketplace.json 后同步根目录 marketplace.json
node scripts/validate-marketplace.mjs --sync
```

欢迎提交 PR 贡献新插件，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 许可协议

本项目采用 [Apache License 2.0](LICENSE)。
