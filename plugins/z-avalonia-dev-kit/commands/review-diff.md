---
description: Review staged or unstaged git changes for bugs, race conditions, AOT/UI hazards, and missing tests
---

Inspect the current repository's uncommitted changes (`git status -sb` and `git diff` / `git diff --cached`).

Produce a concise, actionable code review organized by severity:

1. **Blockers / Bugs**: Logic defects, race conditions, resource leaks, unhandled exceptions, or security flaws.
2. **AOT / Threading / UI Hazards**: Reflection JSON, `ConfigureAwait(false)` before UI state mutation, hardcoded theme colors, or missing null checks.
3. **Test Coverage Gaps**: Edge cases that should have unit or regression tests.
4. **Nitpicks / Readability**: Optional cleanup suggestions.

Cite exact file paths and line ranges. Do not modify files unless the user explicitly asks to apply fixes.
