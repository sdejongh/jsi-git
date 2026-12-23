# JSI Git: instructions for AI agents

JSI Git is a cross-platform (Windows, Linux) desktop GUI covering all of git. MIT, public.
Everything needed to resume development is in this repository. Do not rely on local agent memory.

## Read first
1. `docs/STATUS.md`: what is done, in progress, next. **Update it at the end of every work session.**
2. `docs/DECISIONS.md`: choices made by the maintainer. Do not reopen them without asking.
3. `docs/ARCHITECTURE.md`: layers, contracts, extension points.
4. `docs/UX.md`: interface rules and the three modes.
5. `docs/FEATURES.md`: coverage matrix of git, with status per feature.

## Working agreements (from the maintainer)
- Talk to the maintainer in **French**. Code, comments, commits and docs are in **English**.
- Ask all necessary questions up front before a large piece of work.
- Delegate whatever can be delegated to sub-agents, choosing Opus, Sonnet or Haiku by task complexity. **Never more than 5 in parallel.**
- Commit coherent steps on a work branch. The maintainer reviews and merges to `master`.
- **Version 1.0.0 was released on 2026-12-23 to be tried for real** (maintainer), with what is not checked written in the README and in `docs/releases/`. Work still happens on a work branch, tested on this machine first. Push the work branch when the maintainer asks (it triggers Windows and Linux CI). `master` and release tags only move when the maintainer asks for it. Never force-push.
- **Keep the machine usable.** Heavy commands (cargo, vitest, e2e, builds) run one at a time across agents: `flock target/heavy.lock nice -n 15 <command>`, with the path of the main checkout and `CARGO_BUILD_JOBS` at half of the processors. Stop servers and browsers after use. No large files in `/tmp`.
- Sub-agents work in their own git worktree and branch, and do not push. Whoever integrates merges, looks at the screens in the real application, runs all the checks, then removes the worktree.
- **Before that push, the real application must run on Linux on this machine**: `npm run e2e` passes and the change was seen working in the app, not only in the browser mock or in unit tests. CI is not the place to find out.
- Daily git must be complete before presenting the app as ready. The rarely used tools are hidden until each was checked in the real application (maintainer, 2026-12-23): the list is `src/extensions/frozen.ts`. Do not add a tool to them, and do not finish one, before the daily git is checked.

## Setup and commands
`scripts/setup-dev.sh` installs the prerequisites on Fedora or Debian/Ubuntu. Windows: see `docs/DEVELOPMENT.md`.

| Task | Command |
|---|---|
| Run the app | `npm run tauri dev` |
| All checks | `npm run check` |
| Rust tests | `cargo test --workspace` |
| Frontend tests | `npm test` |
| Regenerate TS types | `npm run bindings` |
| End-to-end tests | `npm run e2e` |
| git-core tests with other versions of git | `scripts/test-git-versions.sh` |

## Hard rules
- Git is only run through `git_core::runner`. No shell strings, no libgit2.
- User-supplied refs and paths never become options: validate refs, use `--end-of-options` where supported, and `--` before paths.
- Every destructive operation takes a restore point first (see ARCHITECTURE, Undo).
- Never decide what git did from its messages when the repository, an exit code or a plumbing command can tell: their wording changes between versions. Git 2.40 is the minimum: newer commands and options go through `runner::Feature`.
- Never edit `src/bindings/` by hand; it is generated.
- No user-visible string outside `src/locales/{en,fr}/`. Both languages in the same change.
- Tests run real git on temporary repositories, isolated from the user's git config. Never run tests against a real repository.
- Tokens and passwords go to the OS keyring, never to logs, settings files or the command log.
- Paths can contain spaces, non-ASCII characters and newlines: parse `-z` output, never split on whitespace.
