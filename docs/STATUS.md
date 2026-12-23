# Status

_Last update: 2026-12-23. Work branch: `feat/initial-app`._

## Done
- Decisions, architecture, UX and coverage matrix written.
- CI and release workflows, contributor docs. The Rust tests run on Windows and Linux. The release workflow has never run.
- UI foundation: shell, three modes, two themes, two languages, design system, feature manifests ("Adding a feature" in ARCHITECTURE.md), mock backend for the browser.
- The UI runs on the real backend: repositories, changes and commit, history, conflicts, branch switching, fetch, pull, push, undo, console, prompts, settings. The mock keeps the same contract, which a test checks.
- End-to-end tests of the daily path in the real application on Linux (`npm run e2e`). First tried by the maintainer on 2026-12-22.
- UI graph and history view (100,000 commits).
- UI conflict resolution `src/features/conflicts`: file list, text editor, non-text cases, banner for merge/rebase/cherry-pick/revert/am.
- UI staging and commit `src/features/{changes,commit}`: by file, block and line, commit form with drafts, hooks, signing, identity. Every commit can be undone.
- UI branches, merge and rebase onto, remotes, stashes, tags `src/features/{branches,merge,remotes,stash,tags}`, with drag and drop in Visual mode. End-to-end tests in `e2e/refs.e2e.ts`.
- UI rewriting of commits `src/features/{rebase,rebase-result,rewrite-commits,pick,reset,recovery,patches}`, on the plan logic of `src/sequencer`. End-to-end tests in `e2e/rewriting.e2e.ts`.
- UI diff viewer `src/components/diff`: unified/split, word level, syntax colours, line selection, images.
- `crates/git-core` foundation: runner, errors, validation, testkit, `repo`, `status`, `refs`, `log`, `graph`, `diff`, `stage`. New modules follow "Adding a domain module" in ARCHITECTURE.md.
- git-core domains `branch`, `remote`, `sync` (fetch, pull, push, ls-remote), `clone`, `tag`, `stash`, `reset`, `file_ops`, `ignore`.
- git-core domains `worktree`, `submodule`, `subtree`, `lfs`, `bisect`, `reflog`, `blame`, `search`, `files`, `history`, `diff` tools.
- git-core domains `commit`, `merge`, `rebase`, `pick`, `conflict`, `outcome`. No editor needed from the host: see `message.rs`.
- git-core domains `patch`, `bundle`, `notes`, `replace`, `sparse`, `config`, `hooks`, `maint`, `plumbing`, `interop`.
- git-core domain `rewrite`: own engine, `filter-repo` deliberately not used (it ends with `reset --hard`). Reviewed independently on 2026-12-22 with a differential fuzzer (`tests/rewrite_fuzz`, DEVELOPMENT.md): about twenty bugs fixed. The UI may expose it on Linux; on Windows only after its tests and fuzzer have run there.
- `src-tauri`: registry, settings, operations, watcher, askpass, editor mode, keyring, undo journal (`git-core::undo`), and commands for every git-core domain (402 in all). Those that lose something for good fail with `confirmationRequired` without `confirmed: true`, on a server too: a forced push, with a lease or not, a deletion, a mirror push (since 2026-12-23).
- `crates/forge`: GitHub, GitLab, Gitea/Forgejo clients. 38 tests against mocked servers, and 8 unit tests.

- UI files, blame, search, bisect `src/features/{files,blame,search,bisect}` (`e2e/files.e2e.ts`).
- UI worktrees, submodules, subtree, LFS, sparse checkout, bundles `src/features/{worktrees,submodules,lfs,sparse,bundles}` (`e2e/trees.e2e.ts`).
- UI configuration, hooks, maintenance, notes, objects and references, import and export `src/features/{config,hooks,maintenance,notes,internals,interop}` (`e2e/admin.e2e.ts`).
- Hosting platforms: accounts, clone, publish, pull requests, issues, builds, releases, in `src-tauri/src/commands/forge*` and the UI (`e2e/forge.e2e.ts`, against an imitation of Gitea). "Hosting platforms" in ARCHITECTURE.md.

## Resume here
**Version 1.0.0** (maintainer, 2026-12-23): the present state is released to be tried for real, with what is not checked in the README and in `docs/releases/v1.0.0.md`. The release is made by `.github/workflows/release.yml`, which leaves a draft for the maintainer to publish: it ran for the first time on 2026-12-23 at `c5126ba` (CI green everywhere, `master` moved there) and built the five packages. The maintainer installed the Windows one and tried a local repository quickly, without a problem; nothing with a server was tried on Windows. What comes back from real use goes first.

An audit was made on 2026-12-23, on another machine (Fedora, git 2.56.1): the code and the real application were read and run, with a scenario in the three modes. What it found and what was done since is under "Audit of 2026-12-23". The work branch was pushed on 2026-12-23 at the maintainer's request: at `6b33d1a`, CI passed everywhere (Windows and git 2.40 included) except one end-to-end test, whose cause is fixed in `0c66c70`. In this order:
1. Read CI for the last push, and ask the maintainer before each push. Then the points that the maintainer found while trying the application (below) and the Review mode when its turn comes (phase 5). On Windows the tests of `prompt_binding.rs` do not run: the stored passwords are only covered there by `tests/prompts.rs`.
2. The open items of the audit, below.
3. **REWRITE screen**, the only domain of git without one: remove a file or a secret from the history, change authors. The engine is ready; its conditions are under "Known problems". Hide it on Windows until its tests and fuzzer have run there.
4. **Coverage audit**: go through FEATURES.md item by item in the real application. `[~]` rows say what is missing; the daily rows were not audited. `JSI_GIT_TOUR=1 npm run e2e -- tour` takes a picture of some tools in the three modes (settings, hooks, maintenance, notes, objects, exchanges, history), not of the daily screens.
5. Phase 4, below. First the interface at 1024x700: the Tools list is too long (Visual fills the sidebar, Compact needs scrolling), a long tool name covers the last tabs in Guided, and "New branch from this commit" is cut in Compact in French.
6. Installers: the Linux packages were built on this machine on 2026-12-23 and the AppImage started; the `.deb` and `.rpm` were not installed. The Windows installers were never started by anyone.

## Audit of 2026-12-23
Done since, each read again by the integrator, with `npm run check`, clippy, `cargo test --workspace` and `npm run e2e` passing on the result:
- Stored secrets only answer a question about a server that the command contacts, asked by the right program (`src-tauri/src/prompt/binding.rs`, "Prompts" in ARCHITECTURE.md). Before, the text of a question was enough, and an SSH server chooses that text.
- A forced push, a deletion on a server, a mirror push and the tags of a server need `confirmed` in Rust. The interface asks as before, and its `confirmations` settings still count.
- The console asks before what a restore point does not hold (files written outside the repository, `lfs prune`, `rerere clear`, `symbolic-ref -d`...), follows aliases named like a command, and keeps a restore point once confirmed.
- The maintenance test no longer expects what only git 2.41 does: the whole of git-core passes on 2.40.0 (built without HTTP: `libcurl-devel` and `expat-devel` were missing).
- End-to-end tests: `see` wants a text that is shown, and `tick` clicks again when the click was lost.
- A change made while a repository opens is no longer lost: a query invalidated during its first reading is read again (`src/ipc/queries.ts`), and a directory created while the watcher lists them is watched. Found by an end-to-end test that failed once in CI; that failure was not reproduced, the cause was measured on the real backend.
- CI: the Rust tests take about eleven minutes on Windows, so the limit for a test that hangs is 25 minutes.
- **CI passed everywhere for the first time at `84a36f0`** (run 51341207949), Windows and git 2.40 included.
- Scope freeze (DECISIONS.md): eight rarely used tools are hidden until each was checked (`src/extensions/frozen.ts`), with a setting to show them. The tests keep proving them.
- A question of trust before git runs in a repository (DECISIONS.md, "Trust" in ARCHITECTURE.md): the runner asks a gate before every process, so no command can go around it. Seen in the real application through `e2e/app.e2e.ts`. Not covered: the paths that the user gives to git (console `-C`, the source of a local clone); another repository put later at a trusted path stays trusted; its host tests only run on Unix.
- The reads that the application starts by itself no longer take the lock of the index (`runner/index_copy.rs`): `git lfs status`, the diffs with the files and the entries of the index took it, and a `git commit` typed in a terminal could fail. Found by an end-to-end test that failed once.
- An account added from the question "No account for <host>" of a repository is linked to that host when its server has another name (a self-hosted GitLab whose SSH name differs from its web site).
- A clone over HTTPS from the list of an account says beforehand when git will ask for a password, with one button to let git sign in with the account. When git asks for a user name and one account serves that server, the question offers it (it reads the server from the text of git's question, which is the only place that names it). The offer of the account was seen working on a real GitLab; the clone over HTTPS on both. Open for the maintainer: should "Let git sign in with this token" be on by default for a new account?
- Open for the maintainer, about trust: a refusal is not remembered, and a moved repository is asked again. Both are kept until told otherwise.

Open, to decide with the maintainer or to do:
- **The frontend tests run on the mock** (10,800 lines), and `src/ipc/contract.test.ts` only checks the names of its commands: what it returns can differ from the real backend without a test failing. Only `e2e/` proves the real application: 76 tests, in Guided and in English.
- A mirror push typed in the console publishes `refs/jsi-git/*`, which can hold untracked files.
- Stored secrets: with OpenSSH before 8.5, an expected SSH server can imitate a passphrase question; a hook that runs during an operation can ask for the secret of its server.
- A crash between the move of the refs and the update of the files of a rewrite leaves the old content as staged changes (`rewrite/refs.rs`); its test needs `JSI_GIT_FUZZ_PRELOAD` and is ignored otherwise.
- Ignored files are not in restore points, and `reset --hard` or a switch can replace one that the target also has: git treats them as expendable. Documented in ARCHITECTURE.md, not shown to the user.
- About 118 messages of invalid input are in English in Rust and shown as they are in French.
- 16 commands have no caller: the four of `rewrite_*`, `stash_export`, `stash_import`, `tag_push`, `tag_delete_remote`, `remote_push_mirror`, `repo_statistics`, `history_describe`, `history_name_rev`, `history_cherry`, `diff_external`, `diff_configured_tool`, `conflict_mark_unresolved`.
- Compact at 1024x700 cuts more than listed in Phase 4: "Modifications", "Nouveaux fichiers", the state of a merge in the sidebar, the message of a merge. In Guided, during a conflict, the commit form covers the new files.
- With no network, TanStack Query may leave the readings of git paused (`networkMode`): seen in a test, not in the application.
- No reading of the status when the window comes back to the front, by choice (`queries.ts`): a change that the watcher misses stays unseen.
- Small repetitions: three directory fields, `shortRef` three times, four lists of the hosting platforms that look alike.

## Plan
| Phase | Content |
|---|---|
| 0 | Workspace scaffold, git runner, Tauri glue, UI shell, CI |
| 1 | Daily git |
| 2 | Advanced git |
| 3 | Hosting platforms |
| 4 | End-to-end pass over all modes, performance, accessibility, packaging, user docs |
| 5 | Review mode (DECISIONS.md, 2026-12-23), after a first try of GitHub and GitLab on real servers |

## Known problems
- Hosting platforms: on 2026-12-23 the maintainer added an account on github.com and on gitlab.com with classic tokens, and it works. On a self-hosted GitLab (SSH remote, whose server has another name than the web site), the maintainer also created a branch, pushed it, opened a merge request and merged it from the application: all went well. The same on github.com, with the deletion of the branch on the server and here (which works on that GitLab too); the interface followed each change (commits behind, main button). A clone over HTTPS from the list of an account asked for a user name and a password, because the token of an account is not used for git unless asked (see the audit). Publishing a local repository to github.com, which creates the repository there, worked too, over SSH. With a second remote over HTTPS to the self-hosted GitLab, the application offered the account that it already had for that server, and git then worked with its token. The clone over HTTPS then worked on github.com and on that GitLab. The token was already used for git on both accounts, so the notice of the clone screen was never seen on a real server, only on the mock. Creating a repository here and publishing it to a new project of that GitLab over HTTPS worked too, all from the application. Not tried on a real server: reviews and comments, a push that the server refuses, issues, builds, releases. Tokens with fine-grained permissions (GitHub and GitLab) are not known to the application: it asks for `repo` or `api`, and would say that they are missing. What is missing is in the FORGE rows of FEATURES.md.
- End-to-end tests: the WebKit driver sometimes types a text twice on a busy machine; type through `App.fill`, which repairs it. Five tests are skipped when an optional program is there or missing, and for the tour.
- Settings and hooks have no restore point: their Undo writes the previous value back while the message is shown. A failed fast-export leaves an incomplete file. A worktree added with "reset the branch" cannot be undone before it is removed.
- LFS transfers and locks were never tried on a real server. CI has no `git subtree`, so its test is skipped there.
- `DirectoryField` and `PathInput` in `src/components` do nearly the same: keep one.
- `git-core`: signing tested with SSH keys only, not GPG or X.509. Several rarely used fetch and clone options (shallow variants, sparse, bare) have no test.
- `git-core`: a renamed stash moves to the top of the list; the UI should say so.
- `git-core`: partial staging is refused for symlinks, submodules, type changes and diffs over 2 MiB; the UI must offer whole-file actions there.
- `git-core`: `-S`/`-G` history filters rescan from the start at each page; use large pages.

- Run the Rust tests on Ubuntu too when touching optional components: Fedora lacks `git daemon` and `git subtree`, which hid two bugs.
- `svn`, `p4`, `cvsimport`, `instaweb` were never run for real.
- Rebase: use `RebaseState.done`/`todo` for progress, not git's step count. Rewording inside a rebase does not run the `commit-msg` hook. The watcher must ignore the temporary `jsi-git-plan-*` worktrees.
- Conflicts: `mark_unresolved` only works before the operation ends. LFS files can only be resolved by side.
- Subtree: `squash` must match the way the directory was added; the UI should remember or detect it.
- `reflog::lost_commits` leaves out the application's own commits, but lists user commits held only by a restore point as lost.
- `diagnose` with repository content may put secrets in the zip: the UI must warn.
- git versions: outputs change between releases (2.56 broke bisect detection). git-core passes on 2.40.0, 2.43.0, 2.47.3, 2.54.0, 2.56.1 and 2.98.0 (`scripts/test-git-versions.sh`); the `latest` CI job can turn red on a new git release without any change here. The tests of `src-tauri` pass on 2.54.0 and 2.98.0; one of their helpers needs git 2.42.
- Unsupported on old git: `worktree add --orphan` before 2.42, `cherry-pick --empty` and reftable before 2.45, `backfill` and ref format migration before 2.49, stash export and import before 2.51. The UI must handle `unsupported`.
- Undo: each continue, skip or abort step has its own restore point, so Undo reverts the last step only. After a rewrite touching several worktrees, or `worktree_add` resetting a branch, undo (or remove) the other worktrees first, or it fails with `branchCheckedOut`. Restore points do not record symbolic refs other than HEAD.
- `lfs_migrate` with `everything` passes each ref as an argument: may exceed the command line limit of Windows with very many refs.
- Single instance needs D-Bus on Linux; without it two apps write the same config files. Installers were never built.
- Conflicts: no syntax colours; LFS files look like other binaries; unsaved choices are lost on restart; the cherry-pick, revert and `am` banners were never looked at nor tested. Undoing a stash conflict relies on journal names (`conflict*`, `stashApply`, `stashPop`).
- Frontend tests time out when the machine is overloaded (clone, history filter, background colouring): run them again alone before looking for a bug.
- Commit: drafts are in local storage. Renaming is only offered for tracked files. The labels of submodules, symlinks and permissions were not looked at in a browser.
- Diff viewer: fast scrolling of 100,000 lines in split view without wrapping drops frames, more so in WebKitGTK; measure again on an idle machine. One blank grid seen once in WebKitGTK. Images need the `diff_sides` command.
- History: a `refs` change reloads every loaded page; keep `LogCursor` in the host for repositories with thousands of refs.
- Not tested in the real application: host key, passphrase, one-time code and editor prompts, the native file and folder pickers, and the interface on Windows. The application once failed to close after the "cancel a clone" test; never reproduced.
- Rewrite, conditions for the UI: one restore point per affected worktree, the others undone first; offer a forced Undo and the removal of stale `.lock` files after a crash; show `skipped_paths`, `retained_refs` and `removed_paths` before confirming; say what is not cleaned (stashes, notes, remote refs, LFS objects, names, emails, paths, binary and UTF-16 files, alternates and `.keep` packs), and that replacing by nothing can join both sides into the secret again. Paths are case-sensitive on Windows too. The engine and its fuzzer pass with git 2.40, 2.54 and 2.98 on Linux.
- Undo refuses or leaves a stray file when a path is a submodule in one version and a file in the other.
- Rebase and patches: splitting works by whole files (lines through Changes); no comparison after a rebase from the very first commit; e-mail, IMAP, quilt import, pull request message and "Copy as a patch" never tried in the real application. No command returns the text of a patch: the UI runs `git show` through `console_run`.
- Refs, missing in the backend: a lease for `tag_push` and `tag_delete_remote` (the UI uses `remote_push`), a fast-forward command, a fetch dry run, a partial stash apply, a restore point for `stash_push`, the configuration in the undo of `remote_remove`, `merge_preview` against another branch than HEAD. No screen for `remote_push_mirror`, `stash_export` and `stash_import`.
- Two repositories with the same folder name have identical tabs.
- UI: at 1024 px wide, Compact truncates commit titles and the Visual drawer covers part of the graph.

## Needs the maintainer
- An access token and a throwaway repository on GitHub, GitLab, Gitea or Forgejo, for the first real try.
- Register OAuth apps on GitHub and GitLab, for browser sign-in (tokens work without it).
- A code-signing certificate, if the Windows SmartScreen warning must go away.
