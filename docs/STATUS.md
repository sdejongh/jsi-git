# Status

_Last update: 2026-12-22. Work branch: `feat/initial-app`._

## Done
- Decisions, architecture, UX and coverage matrix written.
- CI and release workflows, contributor docs. Validated with actionlint; not yet run on GitHub.
- `crates/git-core` foundation: runner, errors, validation, testkit, `repo`, `status`, `refs`, `log`, `graph`, `diff`, `stage`. New modules follow "Adding a domain module" in ARCHITECTURE.md.
- `crates/forge`: GitHub, GitLab, Gitea/Forgejo clients. 93 tests against mocked servers.

## In progress
- UI shell (branch `agent/ui-shell`).
- `src-tauri` glue and undo journal (branch `agent/tauri-glue`).
- git-core domains, backend only: `agent/core-integrate` (commit, merge, rebase, pick, conflict), `agent/core-sync` (branch, remote, clone, tag, stash, reset), `agent/core-inspect` (worktree, submodule, LFS, bisect, reflog, blame, search, files).
- Next: git-core domains patch, bundle, notes, replace, sparse, rewrite, config, hooks, maintenance, plumbing, interop. Then one frontend feature per domain.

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
- `git-core`: Windows behaviour (discovery, cancellation) only checked by cross-target clippy until CI runs. Nothing tested on git 2.40, the stated minimum.
- `git-core`: partial staging is refused for symlinks, submodules, type changes and diffs over 2 MiB; the UI must offer whole-file actions there.
- `git-core`: `-S`/`-G` history filters rescan from the start at each page; use large pages.

## Needs the maintainer
- Register OAuth apps on GitHub and GitLab, for browser sign-in (tokens work without it).
- A code-signing certificate, if the Windows SmartScreen warning must go away.
