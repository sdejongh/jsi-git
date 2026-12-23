# Decisions

Maintainer decisions are marked **M**. Technical decisions derived from them are marked **T** and can be revised with a reason.

| Date | By | Decision |
|---|---|---|
| 2026-12-22 | M | Tauri 2 + React. |
| 2026-12-22 | M | Public open source, MIT. Name: **JSI Git**. |
| 2026-12-22 | M | Several repositories at once: sidebar (groups, live status) plus tabs for open repositories. |
| 2026-12-22 | M | GitHub, GitLab and Gitea/Forgejo integrations. Access token in the OS keyring first; OAuth once the maintainer has registered the OAuth apps. |
| 2026-12-22 | M | Interface in English and French. Code and docs in English. |
| 2026-12-22 | M | Three switchable modes with adapted layouts: Guided (default), Compact, Visual. Light and dark themes for each. |
| 2026-12-22 | M | Destructive operations: automatic restore point and Undo. Confirmation only when it cannot be undone, such as a force push. |
| 2026-12-22 | M | Packages: Windows `.exe` and `.msi`, AppImage, `.deb`, `.rpm`. No Flatpak. |
| 2026-12-22 | M | Daily and advanced git complete before the first presentation. |
| 2026-12-22 | M | Everything an AI agent needs to resume work lives in the repository. |
| 2026-12-22 | T | Drive the system git binary, for full coverage and to respect hooks, SSH, GPG and LFS configuration. Minimum git 2.40; newer features are detected at runtime. |
| 2026-12-22 | T | `ts-rs` generates the TypeScript types. `tauri-specta` v2 showed no stable release. |
| 2026-12-22 | T | CodeMirror 6 rather than Monaco: lighter, and safer on WebKitGTK. |
| 2026-12-22 | T | npm as package manager, because it ships with Node. |
| 2026-12-23 | M | A question of trust at the first opening of a repository: no git command runs in it before. Repositories that the application created or cloned, and those already registered, are trusted. Remembered per folder, can be taken back in the settings. |
| 2026-12-23 | M | A fourth mode, **Review**, for whoever sorts, reads and merges pull requests, for every user. GitHub and GitLab first, Gitea and Forgejo after. Not before the daily git is checked and the hosting platforms were tried on real servers. |
| 2026-12-23 | M | Review, version 1: an inbox of the pull requests of the repositories that are open or registered (not of the whole account), sorted by what is expected of the user (to review, ready to merge, blocked, mine); a page that answers first whether the builds pass, who approved, whether it conflicts and whether it is behind its base; trying the merge locally before merging; opening a pull request in a worktree next to the repository, removed in one click. Approve, ask for changes and comment as a whole. The state of the builds is shown there, read-only, even while the builds screen is hidden. Refreshed at opening, on demand and every few minutes; no system notification. The three other modes keep their Pull requests tab. |
| 2026-12-23 | M | Review, version 2: what changed since the last review (after a rebase or a forced push), comments on lines, files marked as seen, actions on several pull requests. |
| 2026-12-23 | M | Scope freeze: the rarely used tools are hidden, not removed, so that verification concentrates on daily git: exchanges with other systems, bundles, notes, objects and references (with replace), partial content, and issues, builds and releases of the hosting platforms. Each comes back once checked in the real application. For the first presentation this supersedes "Daily and advanced git complete before the first presentation" (2026-12-22): daily git complete first, advanced tools shown again one by one. |
| 2026-12-23 | M | Release the present state as version 1.0.0 on `master`, with installers, to try it for real. What is not checked is written in the README and in the release notes. This replaces "no push until the application is complete": the daily path was tried by the maintainer on github.com and on a self-hosted GitLab, on Linux. |
