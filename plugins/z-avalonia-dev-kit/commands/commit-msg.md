---
description: Draft a concise Conventional Commit message from the currently staged git diff
---

Inspect the staged changes (`git diff --cached --stat` and `git diff --cached`).

Draft a clean Conventional Commit message:
- Subject line: `<type>(<scope>): <imperative summary>` (≤ 72 characters, lowercase)
- Optional short bullet body explaining **why** and key behavior changes when the diff spans multiple areas.

If nothing is staged yet, inspect `git status -sb` and let the user know before drafting from unstaged changes. Do not run `git commit` unless explicitly requested.
