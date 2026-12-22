# Development

This guide covers setup, daily commands and tests. For the design, read [ARCHITECTURE.md](ARCHITECTURE.md).

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Git | 2.40 or later | The app runs this binary. |
| Rust | stable | Installed with rustup. |
| Node.js | 24 or later | npm comes with it. |
| Platform build tools | | See the platform sections below. |

## Linux

Supported: Fedora and Debian or Ubuntu families.

```bash
./scripts/setup-dev.sh
```

The script installs:

- system libraries for Tauri (WebKitGTK 4.1, librsvg, AppIndicator, libxdo);
- Git, Git LFS and Xvfb, for tests without a screen;
- Node.js 24 on Fedora (on Debian or Ubuntu the script prints a link instead);
- Rust through rustup, if it is missing;
- `tauri-driver`, for end-to-end tests;
- npm dependencies.

On other distributions, follow <https://v2.tauri.app/start/prerequisites/> and install the same libraries.

## Windows

Install these before you clone:

1. **Microsoft C++ Build Tools.** Install the "Desktop development with C++" workload from Visual Studio Build Tools.
2. **WebView2 runtime.** Windows 11 includes it. On Windows 10, install the Evergreen runtime from Microsoft.
3. **Rust.** Install with rustup and use the default MSVC toolchain.
4. **Node.js 24 or later.**
5. **Git for Windows.** Version 2.40 or later.

Then run:

```powershell
npm ci
npm run tauri dev
```

Set `git config --global core.autocrlf false` before you clone. The repository uses LF line endings, and the CI checks generated files against them.

## Daily commands

| Task | Command |
|---|---|
| Run the app in development | `npm run tauri dev` |
| Lint and typecheck | `npm run check` |
| Rust tests | `cargo test --workspace` |
| Frontend tests | `npm test` |
| Regenerate TypeScript types from Rust | `npm run bindings` |
| Build the frontend | `npm run build` |
| End-to-end tests | `npm run e2e` |
| git-core tests with other versions of git | `scripts/test-git-versions.sh` |

Run `npm run bindings` after you change a DTO in Rust, and commit the result. CI fails when `src/bindings/` is stale.

## Test suites

- **Rust (`cargo test --workspace`).** Unit and integration tests for `crates/git-core` and `crates/forge`. Git tests create temporary repositories, with `HOME` and the Git config isolated. Git must be on `PATH`. The forge tests use a local mock HTTP server.
- **Frontend (`npm test`).** Vitest and Testing Library. The IPC layer is mocked, so no Rust code runs.
- **End-to-end (`npm run e2e`).** WebdriverIO through `tauri-driver`, on the real app and the real backend. Linux only.
  - The script builds the debug app when a source is newer (`-- --no-build` skips that), then starts its own virtual screen and message bus. Nothing appears on the desktop, and the keyring is never reached. Other arguments go to Vitest: `npm run e2e -- -t "undo"`.
  - Each test makes a `Desk` (`e2e/app.ts`): a temporary home, settings, git configuration and repositories, removed at the end. Never point a test at anything else.
  - A failure leaves a screenshot and the log of the driver in `e2e/artifacts`.
  - It needs `WebKitWebDriver`, `xvfb-run`, `dbus-run-session` and `tauri-driver`, which `scripts/setup-dev.sh` installs.
- **Bindings check.** `npm run bindings` followed by `git diff --exit-code src/bindings`. CI runs it.
- **Versions of git (`scripts/test-git-versions.sh`).** The git-core tests with several versions of git. See below.

`npm run dev` shows the interface in a browser on the mock backend. The address chooses how it starts: `?mode=compact&theme=dark&language=fr`, `?welcome` for the first start, `?git=missing` when git is not installed, `?account=github` (or `gitlab`, `gitea`, `forgejo`) for an account on a hosting platform.

### Fuzzing the rewrite of history

`crates/git-core/tests/rewrite_fuzz/` creates random repositories, rewrites them, and compares the result with a naive implementation written separately (`reference.rs`). It also checks that nothing else changes, that nothing removed remains, and that Undo, Redo and a purge do what they say. The normal test suite runs a few seeds. Run more after any change in `src/rewrite/` or `src/undo/`:

```sh
JSI_GIT_FUZZ_SEED=1000 JSI_GIT_FUZZ_COUNT=2000 cargo test -p git-core --test rewrite_fuzz random_rewrites -- --nocapture
```

A failure prints its seed, which always gives the same repository. These variables help:

| Variable | Effect |
|---|---|
| `JSI_GIT_FUZZ_JOBS` | Repositories processed at the same time (3) |
| `JSI_GIT_FUZZ_COMMITS` | Commits in each repository (14) |
| `JSI_GIT_FUZZ_COPY=<directory>` | Keeps the repository before and after. For one seed |
| `JSI_GIT_FUZZ_TRACE=1` | Prints the git commands |
| `JSI_GIT_FUZZ_TOOLS=1` | Also compares with `git filter-branch` and `git rebase` |
| `JSI_GIT_FILTER_REPO=<path>` | Also compares with this copy of `git filter-repo` |

`attack.rs` interrupts a rewrite. The normal test suite kills the application at some points, and `JSI_GIT_FUZZ_KILL_STEP=1` at all of them. Two tests, for Linux, need more:

```sh
# Kills git itself, at each of its calls that change the disk.
gcc -shared -fPIC -o /tmp/kill.so crates/git-core/tests/rewrite_fuzz/kill.c -ldl
JSI_GIT_FUZZ_PRELOAD=/tmp/kill.so cargo test -p git-core --test rewrite_fuzz git_is_killed -- --ignored --nocapture

# Fills a small disk, with the test program that `cargo test --no-run` names.
unshare -rm sh -c 'mount -t tmpfs -o size=80m tmpfs /mnt &&
  TMPDIR=/mnt JSI_GIT_FUZZ_SMALL_DISK=/mnt <program> full_disk --ignored --nocapture'
```

Continuous integration runs the normal suites on Ubuntu and Windows. See `.github/workflows/ci.yml`.

## Testing with other versions of git

The app runs the git of the user, from 2.40 (`MINIMUM_VERSION` in `crates/git-core/src/runner/binary.rs`) to the latest one. Run this after you change how git-core calls git or reads its output:

```bash
scripts/test-git-versions.sh                             # all the usual versions
scripts/test-git-versions.sh minimum latest              # these two, as CI does
scripts/test-git-versions.sh 2.43.0 -- --test merge      # one version, some tests
```

The script downloads the sources from kernel.org, checks them against the published checksums, and builds them. It works in a Docker container, with your Rust toolchain, and mounts the repository read-only. Do not edit the scripts or the code while it runs.

- Each version is built only once, and kept in `~/.cache/jsi-git/git-versions`. Delete this directory, and the Docker image `jsi-git-versions`, to start over.
- With `--native` it does not use a container. CI does this. Your machine then needs the packages listed in the script.
- To run the app with one of these versions, build it with `--native --build-only`, then put the directory printed by `--native --path` first in `PATH`.

When a version lacks a command or an option, declare it in `runner::Feature` and call `git.require` (typed `Unsupported` error) or `git.supports` (another way to do it). The tests check the error on that version instead of failing.

`latest` follows new releases of git, so CI can fail without any change here. That is the purpose: fix git-core, do not pin the version.

## Releases

Maintainers only. Pushing a `v*` tag runs `.github/workflows/release.yml`. It builds the installers on Windows and Linux, and creates a **draft** GitHub release. Review the draft, then publish it by hand. The packages are not code-signed.

## Working with an AI agent

Everything an agent needs is in this repository. Do not rely on local memory.

1. Read [AGENTS.md](../AGENTS.md). It holds the working rules.
2. Read [STATUS.md](STATUS.md). It lists what is done, in progress and next.
3. Read [DECISIONS.md](DECISIONS.md), [ARCHITECTURE.md](ARCHITECTURE.md), [UX.md](UX.md) and [FEATURES.md](FEATURES.md).
4. Run the checks before you change anything, so you know the baseline.
5. At the end of the session, update [STATUS.md](STATUS.md) and commit it.
