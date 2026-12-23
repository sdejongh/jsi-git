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
| `src/extensions` | The feature manifest, its registry, and the actions features call. See "Adding a feature". |
| `src/sequencer` | What the screens that edit the history share: the plan of a rebase as plain data (`plan.ts`), what it makes (`simulate.ts`), what to say before it starts (`checks.ts`), and running it (`run.ts`: every rebase, cherry-pick and revert goes through `runOnHistory`, which reports how it ended). |
| `src/stores` | UI state kept in Zustand: settings, open tabs, running operations. |
| `src/features/<domain>` | One folder per domain. |
| `src/ipc/<domain>.ts` | Typed wrappers around `invoke`; the only place that calls it. |
| `src/bindings` | Types generated from Rust. |
| `src/locales/{en,fr}/<domain>.json` | One i18n namespace per domain. |

## git-core
- `runner::Git` is a cheap handle bound to the root of a worktree. It carries the context of an operation: cancellation token, progress sink, observer, extra environment. `git.read(..)` and `git.write(..)` build a `Cmd` (argument vector) that ends with `run` (checked), `output` (exit code left to the caller) or `stream` (records as they come).
- Environment: `LC_ALL=C.UTF-8` (English messages; plain `C` would break case-insensitive searches of accented text), `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` for reads, `GIT_PAGER=cat`, `CREATE_NO_WINDOW` on Windows. Read parsing never depends on user config: pass explicit `-c` and format options.
- A read must never take `index.lock`: the user's git runs next to the app. `GIT_OPTIONAL_LOCKS=0` is not enough for `diff` against the worktree, `describe --dirty` and `git lfs status`: run those on a copy of the index (`Git::with_index_copy`), and add new reads to `tests/index_lock.rs`.
- `GitError` is serialisable: `kind` (such as `Conflict`, `AuthFailed`, `NonFastForward`, `DirtyWorktree`, `LockHeld`, `HookFailed`, `NotARepository`, `Cancelled`, `Unknown`), `message`, `command`, `exit_code`, `stderr`. The UI translates `kind` into plain-language help.
- One module per domain, each exposing async functions taking `&Git` and typed option structs. DTOs derive `Serialize`, `Deserialize`, `TS`, with camelCase fields.
- `rewrite` changes history without a worktree: it builds commits and trees in memory and hands them to git as a pack. `plan` runs the whole computation in a temporary object directory, and `execute` refuses if its own result differs from the plan.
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
- Commands are `async fn <domain>_<verb>(state, repo_id: RepoId, ...) -> AppResult<T>` in `src-tauri/src/commands/<domain>.rs`, and contain no git logic.
- The frontend never sends a filesystem path to identify a repository, only a `RepoId` from the registry.
- `state::AppState` holds everything and does not depend on Tauri. Only `lib.rs` and `commands/` do.
- **Operation manager** (`operations.rs`): writes to one repository are serialised, its worktrees included; reads run in parallel, at most 6 per repository and 24 in all. Long operations take a client-generated `opId`, emit `op:state` and `op:progress`, and can be cancelled. Lock files of a killed command are removed, unless another git runs there.
- **Watcher** (`watcher/`): debounced file watching per open repository, emits `repo:changed` with scopes (`status`, `refs`, `config`, `stash`, `operation`). The UI invalidates matching queries. Every write emits all scopes when it ends. Falls back to polling when the system has no watches left. Sidebar-only repositories are announced periodically.
- **Background fetch**: open repositories, at the interval of the settings. It never asks a question: a stored secret answers if it is for one of the remotes or submodules, over the same transport, and anything else is refused without opening the vault.
- **Command log**: every git command emits `git:command` (arguments redacted of credentials, duration, exit code), shown in the Activity panel. Those of the restore points have `isInternal`.
- **Askpass** (`prompt/`): the app binary acts as `GIT_ASKPASS` and `SSH_ASKPASS`. Those cannot carry arguments, so it recognises its role from `JSI_GIT_TOKEN` in the environment (or from `--askpass <question>`). It asks the running app over a local socket (named pipe on Windows), with a random token valid for one operation. Answers are stored only after the operation succeeded, and forgotten when the server refuses them.
- **Which secrets answer** (`prompt/binding.rs`): the text of a question proves nothing, since an SSH server or a hook can choose it. A command that uses the network says what it contacts with `Job::reaching(..)`; the addresses are read before it starts. A stored password needs the same scheme, host and port; one for HTTPS is not given to a question of ssh, which is recognised because `GIT_ASKPASS` and `SSH_ASKPASS` spell the path of the program differently. A stored passphrase needs an SSH remote, or to be the one of `user.signingKey`. Any operation of a partial clone can also use the secrets of its promisor remotes. Otherwise the user is asked, the answer cannot be remembered, and in the background the question is refused. **A new command that uses the network must call `reaching`**, or the user types the password each time.
- **Editors**: the app binary with `--editor` acts as `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR`. An `EditorPlan` supplies prepared contents by kind of file (todo list, messages), and says whether to ask the user, keep the text of git or refuse for the others. Without a plan git keeps its own texts.
- **Secrets** (`secrets.rs`): in the keyring of the system, behind the `SecretStore` trait. `credentials.json` only lists their names. The `Secret` type cannot be printed or serialised.
- **Hosting platforms** (`forge.rs`, `commands/forge/`): the accounts are in the settings, their tokens only in the keyring. A token goes to the address of its account and is never followed to another host. The account of a remote is found by host, after `ssh -G` for an alias, or chosen by the user (`forge.hosts`). `JSI_GIT_KEYRING=memory` replaces the keyring by the memory of the process, for tests.
- **Settings and registry**: `settings.json` and `repositories.json` in the OS config directory (`JSI_GIT_CONFIG_DIR` replaces it, for tests). They have a version, are written atomically, and an unreadable file is kept aside as `<name>.unreadable-<time>`.
- **Console**: `console_run` runs any git command. What changes something gets a restore point; what a restore point does not cover fails with `confirmationRequired` until the user confirms, and still gets a restore point of the rest (except a push). One loss is not confirmed: ignored files are expendable to git, so `checkout`, `reset --hard`, `merge`, `rebase`... overwrite one that the other revision tracks. The classification is a list of what is known to lose something, not a sandbox: external `git-<name>` programs, `bisect run` or `rebase --exec` can do anything.
- The page can only listen to events and call our commands: no plugin is open to it. The list of events and payloads is `src/bindings/BackendEvents.ts`.

### Trust
Git runs the programs that a repository names (`core.fsmonitor`, hooks, filters...), so nothing runs in one before the user trusts it. The question is asked once, when the repository is first opened.

- **Enforcement** is in Rust, twice. `AppState::place`, the only way from a `RepoId` to a `Git`, checks the trust each time. The handles made by `plain_git` also carry a `runner::Gate`, which the runner asks before it starts git, with the directory of the command: moving a handle with `.at(..)` does not avoid it. A refusal is `untrustedRepository`. Terminals and editors are refused too, not the file manager.
- **Without git**: `git_core::unopened` finds a repository, and lists its hooks and the settings that run programs, by reading files. It is best effort, and the dialog says so. Never use git to learn something about a repository that is not trusted.
- **What is remembered**: the folder and its common git directory, in `trusted` of `repositories.json`. A repository removed from the list keeps its trust. One that moved is asked for again.
- **Worktrees** share the trust of their repository, whose configuration and hooks are theirs, if it knows them: a `.git` file that only names a trusted repository is not enough.
- **Submodules** opened on their own are asked for. An operation of the repository around them can use them, as git itself does, so the question also lists the programs of the submodules in `.git/modules`.
- **Not asked**: what the app creates or clones (`AppState::creating`, then `adopt`), unless a repository that is not trusted was there before; and what was in the list before version 2 of `repositories.json`. **A new command that makes a repository must use them.**
- In the UI, `TrustHost` asks for whatever repository is in the active tab. Refusing closes the tab. The settings can withdraw the trust, which closes the tabs and cancels what runs.
- Not covered: a path that the user gives to git, such as `-C` in the console or the address of a local repository to clone.

### Adding a command
For a function `foo::tidy(&Git, &FooOptions)` of `git-core`:

1. In `src-tauri/src/commands/foo.rs` (declared in `commands/mod.rs`):
   ```rust
   /// One line for the frontend: what it does, and what special results mean.
   #[tauri::command]
   pub async fn foo_tidy(
       state: State<'_>,
       repo_id: RepoId,
       options: Option<FooOptions>,
       op_id: Option<OpId>, // only if it can be long
   ) -> AppResult<FooResult> {
       let options = options.unwrap_or_default();
       state
           .write(&repo_id, "foo_tidy") // or `read`, if nothing changes
           .op(op_id)
           .undoable(SnapshotRequest::worktree("fooTidy")) // if git-core says **Destructive**
           .run(|git| async move { foo::tidy(&git, &options).await })
           .await
   }
   ```
   Parameters are checked types (`BranchName`, `RepoPath`...), in camelCase on the UI side. The name given to `write` is the one of the command. Without a repository, use `state.outside(..)`, or `state.creating(..)` to make one.
2. Add it to `handler()` in `src-tauri/src/lib.rs`, in the section of its domain.
3. The builder also has:
   - `.editor(EditorPlan)`: for commands that open an editor.
   - `.in_background()`: for what the user did not ask for. It never shows a question.
   - `.try_run(..)`: when the operation can fail outside git, with an `AppError`.
   - `.run_undoable_if(is_needed, ..)`: to drop the restore point when the result shows that nothing was lost.
4. The restore point names what the operation can change:
   - `SnapshotRequest::refs(name, [refs])` for refs alone, `::worktree(name)` for the index and the files. The current branch is always included; add other refs with `.with_refs(..)`, and `refs/stash` for the stashes.
   - `.at_risk(..)` tells which files it can destroy: `Tracked` by default, `Checkout(revision)`, `Paths(..)` or `Everything`. If one of them cannot be saved, the operation is refused with `unsupported`.
   - `name` is the camelCase key that the UI translates; `.detail(..)` is shown as is.
   - What happens on a server cannot be undone: say so in the comment, so that the UI asks first.
5. Test it in `src-tauri/tests/commands.rs`, which calls commands with JSON as the page does. `page.undone(..)` checks that a destructive command can be undone exactly.
6. `npm run bindings`, then a wrapper in `src/ipc/foo.ts`: `call<FooResult>("foo_tidy", { repoId, options, opId })`, with the name written in full. Add a mock, and the name of the restore point to `undo.operations` in `src/locales/{en,fr}/shell.json`. `src/ipc/contract.test.ts` compares both sides, and fails when a command, an argument, a result type, a mock or one of these names does not match.

A type of the host needed by the UI derives `TS` like those of `git-core`. An event is one line in `events!`, in `src-tauri/src/events.rs`.

## Undo
`git_core::undo` works without Tauri. Before a destructive operation, `undo::snapshot` records HEAD, the refs that will change, and for operations on the worktree the index, the files (untracked ones included, ignored ones excluded) and the merge or rebase in progress. After it, `undo::finish` records what changed. All of it is one commit under `refs/jsi-git/undo/<id>`; `refs/jsi-git/keep/<id>/<n>` protects objects that a commit cannot hold. There is no other journal.

Undo reverts only the effects of the operation, by comparing before, after and now, so what the user did elsewhere since stays. If something it must overwrite changed since, it returns `changedSince` and does nothing, unless forced. It records the current state first, which is what Redo reverts. If anything at risk cannot be saved, the operation is refused rather than started. Restore points expire after 30 days or 100 entries per worktree.

`refs/jsi-git/*` must be excluded from every log, ref list and mirror push.

## Frontend
- React 19, TypeScript strict, Vite, Tailwind 4, Radix primitives, TanStack Query (server state) and Virtual, Zustand (UI state), i18next, cmdk, CodeMirror 6.
- `src/ipc` is the only place that talks to the backend: `call()` for commands, `subscribe()` for events. Types come from `src/bindings`. Errors are always a `GitError` with a `kind`, whose texts are in `errors.json`.
- `src/ipc/mock` is a second backend with the same contract, for the browser and the tests. It keeps its state in memory.
- Settings, repositories, groups and open tabs belong to the backend. `useSettings` and `useRepositories()` hold copies: a change is shown at once, saved, then compared with what was saved. `main.tsx` reads them before the first render, so nothing flashes. Preferences that only one view understands go through `createPreferences(name, defaults)`, or `useViewPreference(name, initial)` for a single value. Only the sizes of panes and columns, and the commit messages being written, stay in `localStorage`.
- `src/app/prompts` answers `prompt:request` and `editor:request`, one question at a time. It reads the open questions at startup, never keeps a secret in a store, and never logs one.
- Query keys start with `[repoId, scope]`, so watcher events can invalidate them. A change reported during a first reading makes it start again when it ends: use `invalidateRepo`, since `invalidateQueries` alone would lose the change.
- **Feature discovery**: the shell loads every `src/features/*/feature.tsx` with `import.meta.glob`. The manifest declares navigation views, palette commands, context-menu items, settings panels and shortcuts. Locale files are discovered the same way. Adding a feature does not touch shared frontend files.
- **Frozen features** (`src/extensions/frozen.ts`, see DECISIONS.md, 2026-12-23): `buildRegistry` leaves them out entirely, unless the user turns on "Show the tools still being checked", and the registry is then rebuilt at once. All manifests are still loaded and checked. Code outside a frozen feature reaches it only after `hasCommand()`, or `isFeatureShown()` for what is not a command. `renderApp` shows them unless told `frozenTools: false`, and so does the e2e `Desk`.
- The only shared Rust file touched by a new command is the handler list in `src-tauri/src/lib.rs`, grouped by domain.

## Adding a feature

A feature is a folder `src/features/<id>/` whose `feature.tsx` exports a manifest. The shell finds it on its own, so no shared file changes. Start from `src/features/repo-info`, the example.

| File                                | Content                                                               |
| ----------------------------------- | --------------------------------------------------------------------- |
| `src/features/<id>/feature.tsx`     | `export default defineFeature({ id: "<id>", ... })`                   |
| `src/features/<id>/mock.ts`         | `export const mockHandlers`: answers to the feature's backend commands in the browser preview and in tests |
| `src/features/<id>/*.test.tsx`      | Tests                                                                 |
| `src/ipc/<domain>.ts`               | Wrappers around `call()`                                              |
| `src/locales/{en,fr}/<id>.json`     | Texts, used as `<id>:key`                                             |

Import from `@/extensions` (manifest and actions), `@/components` (design system) and `@/ipc/<domain>`. Features do not import each other: they cooperate through commands (`runCommand("shell.push", repoId)`, after `hasCommand()` if the feature may be missing), targets and slots.

### What a manifest can contribute

The types in `src/extensions/types.ts` document every field.

| Field              | Adds                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `views`            | A view. Either `component` (a full page) or `list` + `detail` (see below). Load them with `lazy()`.           |
| `commands`         | A palette command, with an optional shortcut (`mod+shift+e`) and place in the Visual toolbar.                 |
| `shortcutNotes`    | A cheat sheet line for a key handled inside a component.                                                      |
| `menus`            | Context-menu entries by target type.                                                                          |
| `detailTabs`       | A tab in the detail of a target, such as Notes on a commit.                                                   |
| `decorations`      | A mark on the rows of a target, such as a CI status.                                                          |
| `dropActions`      | What dropping one target on another does, through `defineDropAction()`. Always provide the menu equivalent.   |
| `settings`         | A settings panel.                                                                                             |
| `banners`          | A banner under the repository header.                                                                         |
| `operationBanners` | The banner of an operation in progress, instead of the generic one.                                           |
| `errorFixes`       | The button offered with an error `kind`, such as "Pull, then push".                                           |
| `slots`            | A component inside the view of another feature, at a place listed in `Slots`, such as the commit form under the list of changes. |
| `background`       | A component mounted for the life of the window, for listeners and dialogs opened by the backend.              |

- **Reserved views.** `src/app/nav/coreViews.ts` fixes the place, icon and shortcut of expected views (`changes`, `branches`, `worktrees`...). Declare a view with that id to take it over. Until then it is a placeholder in the browser preview and hidden in the real app.
- **Known commands.** The shell shows a button for `branch.create` when a feature declares it.
- **Targets** are `repository`, `repositoryGroup`, `commit`, `branch`, `remote`, `tag`, `stash` and `file`. A feature adds a type by declaration merging on `Targets`. A component that shows a target wraps it in `<TargetMenu>`, renders `<Decorations>`, and uses `useDragSource` and `useDropTarget`, so contributions from other features appear there.
- **Reordering inside a view** uses its own nested `DndContext`.

### Views in the three modes

With `list` and `detail`, the shell does the layout: side by side in Guided, one of three panes in Compact, a drawer in Visual. The two share their selection through `useViewSelection(repoId, viewId)` from `@/stores/workspace`, and each starts with `<PanelHeader>`. For finer differences use the `guided:`, `compact:` and `visual:` Tailwind variants, and `<Explain>` for help shown in Guided only. Colours, radii and row heights come from tokens; the default Tailwind palette is removed.

### Reading and changing data

- Read with `useRepoQuery(repoId, scope, name, read)`. It refreshes when the watcher reports `scope`.
- Change with `runOperation({ repoId, title, command, run, success, undoable })`. It tracks progress, reports success with Undo, and explains errors. Return true from `onError` for an error that the view explains itself, as the commit form does when a hook refuses.
- Open dialogs with `openDialog(<MyDialog />)`, and close them from inside with `useDialogHandle()`.
- When an operation cannot be undone, `await confirmDestructive(...)` first and name what is lost.
- For an operation that makes a commit, add `untilPushed: true`: its message stops offering Undo once the branch is pushed, and Undo then asks first. Its restore point also has to be in `makesCommits` of `src/extensions/undo.ts`.
- `onReverted(listener)` tells what was undone or redone, for a view that has something to give back, as the commit form does.

### Showing differences

`<FileDiffView>` from `@/components/diff` shows a `FileDiff` of any kind: text, conflict, image, submodule... It fills a flex column, brings its own `<PanelHeader>`, and calls no backend. `src/features/changes/FileDiff.tsx` is the example.

- Read with the options of `useDiffOptions()`, which the user changes in the toolbar. Put them in the query key and pass them as `options`.
- Give it a `key` made of the path and of what is compared.
- `actions` adds staging: `onLines` receives a `PartialChange` ready for `stage.rs`, `onFile` is offered when lines cannot be separated. Omit it to only read.
- `annotations`, keyed by `lineAnchorKey()`, and `onAddComment` are for reviews.
- The CSP must allow `blob:` in `img-src`, for images.

### Hosting platforms

`@/ipc/forge` has one function for each command, and `usePlace()` to read: cached for a minute, only while a screen shows it, never polled unless a build runs. `@/components/forge` has what the screens share:

- `<WithHosting>` gives the repository of the platform, or says what is missing (remote, account). Outside a screen, `useHosted()` gives it or null, without the network.
- `<ForgeProblem>` says what to do about a refusal, `<StaleNotice>` that what is shown is old.
- `runOnPlatform()` runs what changes something. There is no Undo: ask first when it is serious.
- `<Markdown>` for every text written by others. Never render one otherwise.
- `useWords()` names pull requests as the platform does. Look at `account.capabilities` before offering an action.

### Texts

Both languages are written in the same change. `npm run i18n:fix` puts the non-breaking spaces and apostrophes French needs. Tests fail when a key is missing in one language, when a key used in the code does not exist, and when French typography is wrong.

### Tests

`renderApp({ mode, language, tabs, viewId })` from `src/test/app.tsx` renders the real shell on the mock backend, and `renderInApp(<Component />)` a single component. `overrideMock(command, handler)` replaces one answer. `src/extensions/features.test.ts` checks every manifest for duplicate ids, conflicting shortcuts and missing texts.

`npm run dev` opens the interface at http://127.0.0.1:1420 on the mock backend, without Rust.

## Tests
- `git-core`: integration tests on temporary repositories through the `testkit` helper, which isolates `HOME` and git config.
- `forge`: `wiremock`.
- Frontend: Vitest and Testing Library with a mocked IPC layer.
- End to end: WebdriverIO and `tauri-driver` on the real app, under Xvfb. See DEVELOPMENT.md.
- CI runs all of these on Linux, and everything except e2e on Windows at minimum.
