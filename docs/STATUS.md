# Status

_Last update: 2026-12-22. Work branch: `feat/initial-app`._

## Done
- Decisions, architecture, UX and coverage matrix written.
- CI and release workflows, contributor docs. Validated with actionlint; not yet run on GitHub.
- `crates/forge`: GitHub, GitLab, Gitea/Forgejo clients. 93 tests against mocked servers.

## In progress
- Phase 0: `crates/git-core` (branch `agent/git-core`) and the UI shell (branch `agent/ui-shell`).
- Next in phase 0: `src-tauri` glue, which depends on `git-core`.

## Plan
| Phase | Content |
|---|---|
| 0 | Workspace scaffold, git runner, Tauri glue, UI shell, CI |
| 1 | Daily git |
| 2 | Advanced git |
| 3 | Hosting platforms |
| 4 | End-to-end pass over all modes, performance, accessibility, packaging, user docs |

## Known problems
- `forge` was never run against a real server, and full listings (files, commits, comments) stop silently after 50 pages: the UI must be told about the truncation.
- `forge`: a remote using an SSH host alias is not resolved to its real host.
- `forge`: GitHub thread resolution needs the GraphQL API, not implemented.
- Set `TS_RS_EXPORT_DIR` to `src/bindings`, otherwise `cargo test` writes bindings inside the crate.

## Needs the maintainer
- Register OAuth apps on GitHub and GitLab, for browser sign-in (tokens work without it).
- A code-signing certificate, if the Windows SmartScreen warning must go away.
