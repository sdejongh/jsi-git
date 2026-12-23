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
| 2026-12-23 | M | Scope freeze: the rarely used tools are hidden, not removed, so that verification concentrates on daily git: exchanges with other systems, bundles, notes, objects and references (with replace), partial content, and issues, builds and releases of the hosting platforms. Each comes back once checked in the real application. For the first presentation this supersedes "Daily and advanced git complete before the first presentation" (2026-12-22): daily git complete first, advanced tools shown again one by one. |
