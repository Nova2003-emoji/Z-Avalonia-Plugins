# Contributing to Z-Avalonia Plugins

欢迎向 `Z-Avalonia-Plugins` 贡献轻量、实用的插件！请遵循以下规范以保证所有插件在 **ZCode Avalonia** 与 **ZCode CLI** 中开箱即用。

## 1. 插件目录结构

每个插件放在 `plugins/<plugin-name>/` 下，使用小写字母、数字和短横线命名（如 `my-awesome-plugin`）：

```text
plugins/<plugin-name>/
├── .zcode-plugin/
│   └── plugin.json           # 必填：插件元数据与组件声明
├── skills/                   # 可选：skills/<skill-name>/SKILL.md
├── commands/                 # 可选：commands/<command-name>.md
├── agents/                   # 可选：agents/<agent-name>.md
├── hooks/                    # 可选：hooks/hooks.json 及配套脚本
└── .mcp.json                 # 可选：stdio / HTTP MCP 服务声明
```

## 2. `plugin.json` 最小字段

```json
{
  "name": "my-awesome-plugin",
  "version": "0.1.0",
  "description": "Concise description of what this plugin does.",
  "author": {
    "name": "Your Name"
  },
  "license": "Apache-2.0",
  "skills": "skills",
  "commands": "commands"
}
```

## 3. 在市场目录中登记

1. 编辑权威清单 `.claude-plugin/marketplace.json`，在 `plugins` 数组中添加条目：
   - `"source": "./plugins/<plugin-name>"`
   - 保持 `name`、`version` 与 `.zcode-plugin/plugin.json` 一致
   - 填写中英双语 `displayName_i18n` / `description_i18n` 与 `listing` 字段
   - 准确声明 `componentTypes`（仅允许 `skill`、`command`、`agent`、`hook`、`mcp`）
2. 运行同步与校验脚本：
   ```bash
   node scripts/validate-marketplace.mjs --sync
   node scripts/validate-marketplace.mjs
   ```

## 4. 安全与兼容性底线

- **无 Webview 页面**：本仓库只收录可在 ZCode Avalonia 原生运行的 `skill` / `command` / `agent` / `hook` / `mcp` 插件，不收录依赖 Electron `<webview>` 沙箱的界面插件。
- **优先零外部依赖**：Node.js 脚本应直接使用内置模块，确保 GitHub Archive 直接安装后无需 `npm install`。
- **路径边界安全**：MCP 与 Hook 脚本严禁越界读写项目目录之外的敏感路径，严禁硬编码个人用户名、局域网 IP、内网主机名或任何密钥。
- **只读优先**：子代理（`agents/*.md`）如用于审查/分析，应显式限制 `tools` 列表并收紧权限。
