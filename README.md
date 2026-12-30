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

> [!NOTE]
> 所有插件均**零外部依赖、零云端遥测、零 Electron `<webview>` 页面**，开箱即用并可在 Windows / Linux / macOS 上直接安装。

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
│   └── workspace-notes-mcp/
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
