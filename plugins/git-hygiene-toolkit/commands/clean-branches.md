---
description: List local branches already merged into the current base branch and propose safe cleanup commands
---

Run `git branch -vv` and `git branch --merged` to identify local branches whose commits are already included in the active base branch.

Present a table of candidates (excluding `main`, `master`, `develop`, and the currently checked-out branch) with their last commit hash and subject, along with the exact `git branch -d <branch>` commands the user can approve. Never delete branches automatically without explicit confirmation.
