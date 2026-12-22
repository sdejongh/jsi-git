# Architecture

```
React UI (src/)  ->  Tauri commands (src-tauri/)  ->  git-core (crates/git-core)  ->  git binary
                                                 ->  forge (crates/forge)         ->  GitHub / GitLab / Gitea APIs
```

## Layout
| Path | Role |
|---|---|
| `crates/git-core` | Runs git, parses output, implements operations. No Tauri dependency; testable alone. |
| `crates/forge` | HTTP clients for hosting platforms behind one `Forge` trait. No Tauri dependency. |
| `src-tauri` | Thin commands, repository registry, settings, file watcher, operation manager, credentials prompt, undo journal. |
| `src/app` | Shell: layouts per mode, tabs, sidebar, palette, settings. |
| `src/components` | Shared design system. |
| `src/features/<domain>` | One folder per domain. |
| `src/ipc/<domain>.ts` | Typed wrappers around `invoke`; the only place that calls it. |
| `src/bindings` | Types generated from Rust. |
| `src/locales/{en,fr}/<domain>.json` | One i18n namespace per domain. |

## git-core
- `runner::Git` is bound to a working directory. It builds a `tokio` process with an argument vector and provides `output` (bytes), `run` (checked), `stream` (line/progress callbacks) and stdin input. All take a cancellation token.
- Environment: `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` for reads, `GIT_PAGER=cat`, `CREATE_NO_WINDOW` on Windows. Read parsing never depends on user config: pass explicit `-c` and format options.
- `GitError` is serialisable: `kind` (such as `Conflict`, `AuthFailed`, `NonFastForward`, `DirtyWorktree`, `LockHeld`, `HookFailed`, `NotARepository`, `Cancelled`, `Unknown`), `message`, `command`, `exit_code`, `stderr`. The UI translates `kind` into plain-language help.
- One module per domain, each exposing async functions taking `&Git` and typed option structs. DTOs derive `Serialize`, `Deserialize`, `TS`, with camelCase fields.
- Commit graph lanes are computed in Rust, page by page, with resumable state, so 100k+ commit histories scroll smoothly.

## src-tauri
- Commands are `async fn <domain>_<verb>(state, repo: RepoId, ...) -> Result<T, AppError>` in `src-tauri/src/commands/<domain>.rs`, and contain no git logic.
- The frontend never sends a filesystem path to identify a repository, only a `RepoId` from the registry.
- **Operation manager**: writes to one repository are serialised; reads run in parallel. Long operations take a client-generated `opId`, emit `op:progress`, and can be cancelled.
- **Watcher**: debounced file watching per open repository, emits `repo:changed` with scopes (`status`, `refs`, `config`, `stash`, `operation`). The UI invalidates matching queries. Sidebar-only repositories are refreshed periodically.
- **Command log**: every git command emits `git:command` (arguments redacted of credentials, duration, exit code), shown in the Activity panel.
- **Askpass**: the app binary, started with a `--askpass` argument, acts as `GIT_ASKPASS` and `SSH_ASKPASS`. It asks the running app over a local socket protected by a per-session secret.
- **Editors**: the app binary with `--editor` acts as `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR`, supplying a prepared todo list or message.

## Undo
Before a destructive operation, `undo::snapshot` records HEAD, the refs that will change, the index and the working tree (untracked files included, ignored files excluded) as commits under `refs/jsi-git/undo/<id>`, plus a journal entry. Undo restores them, after snapshotting the current state so that it can be redone. Refuse to undo when the relevant refs moved since, unless the user confirms. Snapshots expire after 30 days or 100 entries.
`refs/jsi-git/*` must be excluded from every log, ref list and mirror push.

## Frontend
- React 19, TypeScript strict, Vite, Tailwind 4, Radix primitives, TanStack Query (server state) and Virtual, Zustand (UI state), i18next, cmdk, CodeMirror 6.
- Query keys start with `[repoId, scope]`, so watcher events can invalidate them.
- **Feature discovery**: the shell loads every `src/features/*/feature.tsx` with `import.meta.glob`. The manifest declares navigation views, palette commands, context-menu items, settings panels and shortcuts. Locale files are discovered the same way. Adding a feature does not touch shared frontend files.
- The only shared Rust file touched by a new command is the handler list in `src-tauri/src/lib.rs`, grouped by domain.

## Tests
- `git-core`: integration tests on temporary repositories through the `testkit` helper, which isolates `HOME` and git config.
- `forge`: `wiremock`.
- Frontend: Vitest and Testing Library with a mocked IPC layer.
- End to end: WebdriverIO and `tauri-driver` on the real app, under Xvfb.
- CI runs all of these on Linux, and everything except e2e on Windows at minimum.
