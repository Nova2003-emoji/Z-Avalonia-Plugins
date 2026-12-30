---
description: Generate bilingual grouped release notes from commits since the latest git tag
---

Find the latest reachable git tag (`git describe --tags --abbrev=0`) and inspect `git log --oneline <tag>..HEAD`.

Group the commits cleanly into:
- **Features (新功能)**
- **Fixes & Stability (修复与稳定性)**
- **Tooling / Docs / Chores (工程与文档)**

Write concise bilingual (Chinese + English) release notes highlighting user-visible impact rather than raw commit hashes alone. Do not create a tag or push anything.
