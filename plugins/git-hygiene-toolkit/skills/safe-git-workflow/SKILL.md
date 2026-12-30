---
name: safe-git-workflow
description: Enforce clean feature branches, isolated git worktrees, atomic commits, privacy sanitization, and pre-push safety checks.
---

# Safe Git Workflow & Hygiene

Follow these guidelines when managing branches, commits, and releases:

1. **Isolate Parallel Features**:
   - Create one dedicated feature branch per independent task (`feat/<slug>`, `fix/<slug>`, `chore/<slug>`).
   - Use `git worktree add` when working on multiple branches simultaneously, and clean up temporary worktrees with `git worktree remove` after committing.
2. **Pre-Commit Privacy Check**:
   - Before committing, verify `git diff --cached` contains zero API keys, private keys, personal home paths, internal hostnames, or private LAN IP addresses.
3. **Non-Destructive History**:
   - Never run `git push --force` to `main` / `master` / release branches, and never run `git reset --hard` on uncommitted user work without explicit approval.
4. **Release Discipline**:
   - Never push commits or create/push release tags (`v*`) until builds, automated tests, and packaging checks pass and the user explicitly confirms release publication.
