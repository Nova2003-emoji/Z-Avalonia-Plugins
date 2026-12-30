---
name: workspace-notes
description: Track per-project scratchpad notes, follow-ups, and TODO items using the workspace-notes MCP tools stored in .zcode-notes.json.
---

# Workspace Notes & TODO Workflow

When the user asks to remember a follow-up task, record a release checklist item, or inspect pending project notes:

1. Prefer the `workspace-notes` MCP tools (`notes_list`, `notes_add`, `notes_toggle`, `notes_remove`) over editing `.zcode-notes.json` manually.
2. Keep note text concise and actionable (one item per task, optional short tag such as `bug`, `release`, or `review`).
3. Remind the user to add `.zcode-notes.json` to `.gitignore` if they want notes kept strictly local and untracked.
