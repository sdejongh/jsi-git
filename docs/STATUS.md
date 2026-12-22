# Status

_Last update: 2026-12-22. Work branch: `feat/initial-app`._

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
- git-core domains `branch`, `remote`, `sync` (fetch, pull, push, ls-remote), `clone`, `tag`, `stash`, `reset`, `file_ops`, `ignore`. Backend only.
- git-core domains `worktree`, `submodule`, `subtree`, `lfs`, `bisect`, `reflog`, `blame`, `search`, `files`, `history`, `diff` tools. Backend only.
- git-core domains `commit`, `merge`, `rebase`, `pick`, `conflict`, `outcome`. Backend only. No editor needed from the host: see `message.rs`.
- git-core domains `patch`, `bundle`, `notes`, `replace`, `sparse`, `config`, `hooks`, `maint`, `plumbing`, `interop`. Backend only.
- git-core domain `rewrite`: own engine, `filter-repo` deliberately not used (it ends with `reset --hard`). Reviewed independently on 2026-12-22 with a differential fuzzer (`tests/rewrite_fuzz`, DEVELOPMENT.md): about twenty bugs fixed. The UI may expose it on Linux; on Windows only after its tests and fuzzer have run there.
- `src-tauri`: registry, settings, operations, watcher, askpass, editor mode, keyring, undo journal (`git-core::undo`), and commands for every git-core domain (347). Those that lose something for good fail with `confirmationRequired` without `confirmed: true`.
- `crates/forge`: GitHub, GitLab, Gitea/Forgejo clients. 93 tests against mocked servers.

## In progress
- Files, blame, search, bisect (`agent/ui-files`): being moved from mock data to the real backend.
- Worktrees, submodules, subtree, LFS, sparse checkout, bundles (`agent/ui-trees`).
- Configuration, hooks, maintenance, notes, replace, plumbing, interop (`agent/ui-admin`).
- Next: rewrite of history (see its conditions below), forge commands and UI, then phase 4.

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
- `worktree_remove` without force deletes ignored files (such as `.env`) without asking, and scheduling maintenance needs no confirmation: the UI must warn in both cases.
- `lfs_migrate` with `everything` passes each ref as an argument: may exceed the command line limit of Windows with very many refs.
- Single instance needs D-Bus on Linux; without it two apps write the same config files. Installers were never built.
- Conflicts: no syntax colours; LFS files look like other binaries; unsaved choices are lost on restart; the cherry-pick, revert and `am` banners were never looked at nor tested. Undoing a stash conflict relies on journal names (`conflict*`, `stashApply`, `stashPop`).
- Frontend tests time out when the machine is overloaded (clone, history filter, background colouring): run them again alone before looking for a bug.
- Commit: drafts are in local storage. Renaming is only offered for tracked files. The labels of submodules, symlinks and permissions were not looked at in a browser.
- Diff viewer: fast scrolling of 100,000 lines in split view without wrapping drops frames, more so in WebKitGTK; measure again on an idle machine. One blank grid seen once in WebKitGTK. Images need the `diff_sides` command.
- History: a `refs` change reloads every loaded page; keep `LogCursor` in the host for repositories with thousands of refs.
- Not tested in the real application: host key, passphrase, one-time code and editor prompts, the native folder picker, and everything on Windows. The application once failed to close after the "cancel a clone" test; never reproduced.
- Rewrite, conditions for the UI: one restore point per affected worktree, the others undone first; offer a forced Undo and the removal of stale `.lock` files after a crash; show `skipped_paths`, `retained_refs` and `removed_paths` before confirming; say what is not cleaned (stashes, notes, remote refs, LFS objects, names, emails, paths, binary and UTF-16 files, alternates and `.keep` packs), and that replacing by nothing can join both sides into the secret again. Paths are case-sensitive on Windows too. The engine and its fuzzer pass with git 2.40, 2.54 and 2.98 on Linux.
- Undo refuses or leaves a stray file when a path is a submodule in one version and a file in the other.
- Rebase and patches: splitting works by whole files (lines through Changes); no comparison after a rebase from the very first commit; e-mail, IMAP, quilt import, pull request message and "Copy as a patch" never tried in the real application. No command returns the text of a patch: the UI runs `git show` through `console_run`.
- Refs, missing in the backend: a lease for `tag_push` and `tag_delete_remote` (the UI uses `remote_push`), a fast-forward command, a fetch dry run, a partial stash apply, a restore point for `stash_push`, the configuration in the undo of `remote_remove`, `merge_preview` against another branch than HEAD. No screen for `remote_push_mirror`, `stash_export` and `stash_import`.
- UI: at 1024 px wide, Compact truncates commit titles and the Visual drawer covers part of the graph.

## Needs the maintainer
- Register OAuth apps on GitHub and GitLab, for browser sign-in (tokens work without it).
- A code-signing certificate, if the Windows SmartScreen warning must go away.
