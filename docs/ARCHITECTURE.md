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
- `runner::Git` is a cheap handle bound to the root of a worktree. It carries the context of an operation: cancellation token, progress sink, observer, extra environment. `git.read(..)` and `git.write(..)` build a `Cmd` (argument vector) that ends with `run` (checked), `output` (exit code left to the caller) or `stream` (records as they come).
- Environment: `LC_ALL=C.UTF-8` (English messages; plain `C` would break case-insensitive searches of accented text), `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` for reads, `GIT_PAGER=cat`, `CREATE_NO_WINDOW` on Windows. Read parsing never depends on user config: pass explicit `-c` and format options.
- `GitError` is serialisable: `kind` (such as `Conflict`, `AuthFailed`, `NonFastForward`, `DirtyWorktree`, `LockHeld`, `HookFailed`, `NotARepository`, `Cancelled`, `Unknown`), `message`, `command`, `exit_code`, `stderr`. The UI translates `kind` into plain-language help.
- One module per domain, each exposing async functions taking `&Git` and typed option structs. DTOs derive `Serialize`, `Deserialize`, `TS`, with camelCase fields.
- Commit graph lanes are computed in Rust, page by page, with resumable state, so 100k+ commit histories scroll smoothly.

### Adding a domain module
`refs.rs` is the simplest complete example; `stage.rs` shows writes. For a domain `foo`:

1. Create `crates/git-core/src/foo.rs` and add `pub mod foo;` to `lib.rs`, in alphabetical order. Nothing else shared needs to change.
2. Write free async functions taking `&Git` first, then checked types, then an options struct if there are more than two settings:
   ```rust
   #[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
   #[serde(rename_all = "camelCase", default)]
   #[ts(export, optional_fields)]
   pub struct DeleteOptions {
       /// Even if it is not merged.
       #[ts(as = "Option<_>", optional)] // for fields that are not an Option
       pub force: bool,
   }

   /// Deletes a local branch. **Destructive**: the caller takes a restore point first.
   pub async fn delete_branch(git: &Git, name: &BranchName, options: &DeleteOptions) -> Result<()> {
       git.write("branch")
           .arg("--delete")
           .arg_if(options.force, "--force")
           .rev(name)
           .run()
           .await?;
       Ok(())
   }
   ```
3. Arguments:
   - Take `BranchName`, `TagName`, `Revision`, `RemoteName`, `RemoteUrl` (`validate`) and `RepoPath`, never a bare `String` that reaches git as a positional argument. They are checked when deserialised, so Tauri commands get this for free. Declare new ones with `checked_string!`.
   - Free text goes in `--option=value`, through `validate::no_nul`. Positional values go through `.rev(..)`, and paths through `.paths(..)`, or `.paths_from_stdin(..)` when the user can select many.
   - `read` for commands that change nothing, `write` for the others. The host serialises writes.
   - `.progress()` first, right after `write(..)`, on commands that have `--progress`.
4. Output: ask for a machine format (`-z`, `--porcelain`, `--format` with `%x00` or `%00`), and pass every option that a user setting could change. Read it with `Output::nul_fields` and `parse::Fields`, or `refs::parse_records` for `for-each-ref`. Paths printed by git become `RepoPath::from_git`, ref names `text::escape`, displayed text `text::lossy`. Malformed output is `GitError::parse`, never a panic.
5. Results are DTOs: `#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]`, `#[serde(rename_all = "camelCase")]`, `#[ts(export)]`. Enums with data use `#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]`. Type names are global in `src/bindings`: make them specific. Durations and dates are integers (seconds since the epoch).
6. Errors: exit codes that are answers go in `.ok_codes(..)`. If git refuses for a reason the UI should explain, add its message to `RULES` in `error.rs`, and a `GitErrorKind` only if no existing one fits. A conflict that leaves an operation in progress is a result, not an error: see `repo::operations`.
7. For a feature newer than git 2.40, add it to `runner::Feature` and call `git.require(..)`. For an optional component such as `lfs`, use `git.has_subcommand(..)`.
8. Tests go in `crates/git-core/tests/foo.rs`, starting with `#![allow(clippy::unwrap_used)]`, on repositories made by `testkit::Sandbox`. Prepare and check with `TestRepo` (which runs git directly), and call the module with `repo.git().await`. Cover at least: a repository without commits, paths with spaces, accents and line breaks (`#[cfg(unix)]` for names Windows forbids), and hostile user configuration.
9. Run `npm run bindings`, which is `cargo test --workspace --lib export_bindings` after emptying `src/bindings`, and commit the result. `.cargo/config.toml` sets the directory and maps 64-bit integers to `number`.

Paths that are not valid UTF-8 reach the UI as strings where each invalid byte is written `\u0000` followed by two hexadecimal digits. The UI sends them back unchanged and only prettifies them for display.

## src-tauri
- Commands are `async fn <domain>_<verb>(state, repo: RepoId, ...) -> Result<T, AppError>` in `src-tauri/src/commands/<domain>.rs`, and contain no git logic.
- The frontend never sends a filesystem path to identify a repository, only a `RepoId` from the registry.
- **Operation manager**: writes to one repository are serialised; reads run in parallel. Long operations take a client-generated `opId`, emit `op:progress`, and can be cancelled.
- **Watcher**: debounced file watching per open repository, emits `repo:changed` with scopes (`status`, `refs`, `config`, `stash`, `operation`). The UI invalidates matching queries. Sidebar-only repositories are refreshed periodically.
- **Command log**: every git command emits `git:command` (arguments redacted of credentials, duration, exit code), shown in the Activity panel.
- **Askpass**: the app binary, started with a `--askpass` argument, acts as `GIT_ASKPASS` and `SSH_ASKPASS`. It asks the running app over a local socket protected by a per-session secret.
- **Editors**: the app binary with `--editor` acts as `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR`, supplying a prepared todo list or message. `git-core` does not need it: its commit, merge, rebase and pick functions set both variables themselves for each command, with an editor made of git alone (see `message.rs`). It serves commands run outside of them, such as in the console.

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
