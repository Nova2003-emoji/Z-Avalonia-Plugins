---
description: View, add, complete, or remove per-project TODO items via the workspace-notes MCP server
---

Use the `workspace-notes` MCP tools to fulfill the user's request:
- No arguments or "list": call `notes_list` and present open & completed items clearly.
- Adding a task: call `notes_add` with concise text and an optional tag.
- Completing/reopening a task: call `notes_toggle` with the matching note ID.
- Removing a task: call `notes_remove` with the matching note ID.
