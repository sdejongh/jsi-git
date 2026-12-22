# Coverage of git

Status: `[ ]` to do, `[~]` partial, `[x]` done (backend, UI in all three modes, both languages, tests).
IDs are stable; use them in commits and in `STATUS.md`.

## Daily git
- [ ] **REPO** Add, create (`init`: initial branch, bare, SHA-256), clone (`clone`: branch, depth, partial filter, recursive, single branch), groups, multi-repo fetch/pull/status, trust prompt for `safe.directory`
- [ ] **STATUS** Status, stage/unstage by file, hunk and line (`add`, `apply --cached`, `reset`), discard (`restore`, `clean`), rename/remove (`mv`, `rm`), ignore editor, assume-unchanged/skip-worktree, intent-to-add
- [ ] **DIFF** Unified/split, word diff, whitespace options, images, binary, large files, syntax highlighting, compare any two revisions, external `difftool`
- [ ] **COMMIT** Commit, amend, fixup/squash, sign-off, co-authors, trailers, templates, signing (GPG, SSH, X.509), author/date override, empty commit, skip hooks, hook output
- [ ] **HISTORY** Graph, filters (author, date, path, message, content `-S`/`-G`, branch), commit detail, file history with renames, line history (`-L`), signature verification, `shortlog` statistics, `describe`, `name-rev`, `cherry`
- [ ] **BRANCH** Create, switch, rename, delete, upstream, merged state, ahead/behind, detached HEAD, orphan branches, description, compare
- [ ] **REMOTE** Add/edit/remove/prune, fetch options, pull (merge, rebase, ff-only, autostash), push (upstream, tags, force-with-lease, force, delete, mirror, push options), refspecs, credentials, `ls-remote`
- [ ] **MERGE** Merge (ff, no-ff, squash, strategies and options, octopus), preview with `merge-tree`, abort/continue
- [ ] **REBASE** Rebase, interactive (pick, reword, edit, squash, fixup, drop, exec, reorder), `--onto`, autosquash, autostash, update-refs, rebase-merges, continue/skip/abort, `range-diff` result
- [ ] **CONFLICT** Three-way editor, ours/theirs/both by hunk, delete/modify and rename conflicts, binary conflicts, external `mergetool`, `rerere`
- [ ] **PICK** Cherry-pick and revert (one, several, range, merge commit mainline), sequencer continue/skip/abort
- [ ] **RESET** Reset soft/mixed/hard/keep/merge, restore a file from any revision
- [ ] **STASH** Create (selected files, untracked, staged only, keep index), show, apply, pop, drop, branch, rename, export/import
- [ ] **TAG** Lightweight, annotated, signed, verify, push, delete local/remote
- [ ] **UNDO** Restore points, undo/redo, undo history

## Advanced git
- [~] **WORKTREE** Add, list, move, lock, prune, repair, open as tab (prune and repair were never tried in the real application)
- [~] **SUBMODULE** Add, init, update, sync, deinit, status, branch, foreach fetch; `subtree` when installed (missing: subtree is not covered by CI, where it is not installed)
- [~] **LFS** Install, track, status, fetch/pull/push, locks, prune, migrate (missing: transfers and locks were never seen against a real LFS server)
- [~] **BISECT** Guided bisect, skip, automated run, log/replay, visualisation (suspects are a list that leads to History, not marks in the graph; skip and replay are not in the end-to-end tests)
- [ ] **REFLOG** Browse, restore, recover lost commits (`fsck --lost-found`), expire
- [~] **BLAME** Blame with ignore-revs, move/copy detection, navigate to previous revision (ignore-revs and move/copy are not in the end-to-end tests)
- [~] **SEARCH** `grep` in tree or any revision, regex, pathspecs (results arrive when the search ends, not as they are found; regex and pathspecs are not in the end-to-end tests)
- [~] **FILES** Tree at any revision, view/save file, last modification, `archive`, attributes and ignore checks (ignore checks live in Changes; `archive`, compare, attributes and the native save dialog are not in the end-to-end tests)
- [ ] **PATCH** `format-patch`, `am`, `apply` (check, 3-way, reverse), `request-pull`, `send-email`, `imap-send`, `quiltimport`
- [x] **BUNDLE** Create, verify, clone/fetch from bundle
- [~] **NOTES** Add, edit, remove, merge, namespaces. Missing: merge and copy never tried in the real application.
- [x] **REPLACE** Replace refs, grafts
- [~] **SPARSE** Sparse checkout (cone and pattern), partial clone `backfill`, shallow deepen/unshallow (patterns, sparse index and reapply were never tried in the real application)
- [ ] **REWRITE** Remove file from history, change authors, split commit; `git history`/`replay` when available, `filter-repo` when installed, `filter-branch` fallback
- [~] **CONFIG** Graphical editor by scope with origin, includes, aliases, `mailmap`, attributes, identity profiles per repository. Missing: never tried in the real application: applying an identity profile, saving mailmap and attributes, includes, renaming or removing a section.
- [~] **HOOKS** List, enable, edit, create from sample, run, `core.hooksPath`. Missing: "Try it" and `core.hooksPath` never tried in the real application.
- [~] **MAINT** `gc`, `maintenance` (including scheduling), `repack`, `prune`, `pack-refs`, `commit-graph`, `multi-pack-index`, `fsck`, `count-objects`, large-object report, `scalar`, fsmonitor, `diagnose`, `bugreport`. Missing: only the clean up was tried in the real application; schedule and `scalar` deliberately never run for real.
- [~] **PLUMBING** Object inspector (`cat-file`, `ls-tree`, `rev-parse`, `for-each-ref`, index entries), ref editor (`update-ref`, `symbolic-ref`), reftable migration. Missing: "edit a copy", symbolic refs and the conversion to reftable never tried in the real application.
- [ ] **CONSOLE** Integrated git console with completion, so any command remains reachable
- [~] **INTEROP** `svn`, `p4`, `cvsimport`, `fast-export`/`fast-import`, `daemon`, `instaweb`: guided forms when the component is installed. Missing: `svn`, `p4`, `cvsimport`, `daemon` and `instaweb` have their screens, but were never run against the real programs (not installed on the development machine)

## Hosting platforms
- [ ] **FORGE-AUTH** Accounts, several per platform, self-hosted instances, tokens in the keyring
- [ ] **FORGE-REPO** Browse and clone from an account, create, fork, publish a local repository
- [ ] **FORGE-PR** List, view, create, check out, review, comment, merge, CI status
- [ ] **FORGE-ISSUE** List, view, create, comment, branch from issue
- [ ] **FORGE-CI** Pipeline and check status per commit, logs link, rerun
- [ ] **FORGE-RELEASE** List and create releases from tags

## Application
- [ ] **SHELL** Sidebar, tabs, palette, shortcuts, session restore, activity panel
- [ ] **MODES** Guided, Compact, Visual; light/dark/system
- [ ] **I18N** English, French
- [ ] **A11Y** Keyboard, screen reader labels, contrast
- [ ] **PACKAGING** exe, msi, AppImage, deb, rpm; update check
