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

`npm run dev` shows the interface in a browser on the mock backend. The address chooses how it starts: `?mode=compact&theme=dark&language=fr`, `?welcome` for the first start, `?git=missing` when git is not installed.

Continuous integration runs these on Ubuntu and Windows. See `.github/workflows/ci.yml`.

## Releases

Maintainers only. Pushing a `v*` tag runs `.github/workflows/release.yml`. It builds the installers on Windows and Linux, and creates a **draft** GitHub release. Review the draft, then publish it by hand. The packages are not code-signed.

## Working with an AI agent

Everything an agent needs is in this repository. Do not rely on local memory.

1. Read [AGENTS.md](../AGENTS.md). It holds the working rules.
2. Read [STATUS.md](STATUS.md). It lists what is done, in progress and next.
3. Read [DECISIONS.md](DECISIONS.md), [ARCHITECTURE.md](ARCHITECTURE.md), [UX.md](UX.md) and [FEATURES.md](FEATURES.md).
4. Run the checks before you change anything, so you know the baseline.
5. At the end of the session, update [STATUS.md](STATUS.md) and commit it.
