# JSI Git

A cross-platform desktop app for Git, for Windows and Linux, in English and French. It runs the Git installed on your machine, with a visual interface for daily work and for the advanced operations.

> **Not production ready.** Do not rely on it yet for work that you cannot afford to lose: keep a copy of what matters.
>
> **Status: version 1.0.0, a first release to be tried for real.** Daily work was checked by a person on Linux, with github.com and a self-hosted GitLab. **On Windows it was only installed and tried quickly on a local repository**, and several parts were only proved by automated tests. Read [what was checked and what was not](docs/releases/v1.0.0.md) before you rely on it.

## Install

Download a package from the [releases](../../releases): `.exe` or `.msi` for Windows, AppImage, `.deb` or `.rpm` for Linux. Git 2.40 or later must be installed.

The Windows installers are not signed: SmartScreen will warn.

## What it does

- Open several repositories at once, with a sidebar and tabs.
- Stage, commit, amend and review diffs, including hunks and lines.
- Branches, tags, merges, rebases, cherry-picks, reverts, stashes and worktrees.
- Commit graph for large histories.
- Remotes: clone, fetch, pull and push, with any Git server.
- Undo for destructive operations, through automatic restore points.
- GitHub, GitLab and Gitea/Forgejo: accounts, clone from your list, publish, pull requests.
- A question of trust before Git runs anything in a repository that you did not create.
- English and French, light and dark themes, three layouts.

## Not checked yet

- **Windows**: the automated tests pass there, and the application was installed and tried quickly on a local repository. Nothing with a server was tried there.
- On hosting platforms: reviews and comments, a push that the server refuses. Gitea and Forgejo were never tried on a real server.
- Access tokens with fine-grained permissions are not supported: use a classic token.
- Eight rarely used tools are hidden until each was checked (partial content, bundles, notes, objects and references, exchanges with other systems, issues, builds, releases). A setting shows them.
- There is no screen yet to rewrite the history.

Known problems are listed in the [release notes](docs/releases/v1.0.0.md) and in [docs/STATUS.md](docs/STATUS.md).

The list of Git features and the status of each is in [docs/FEATURES.md](docs/FEATURES.md).

## How it works

JSI Git runs the Git binary installed on your system. Your hooks, SSH keys, GPG setup and Git LFS configuration keep working. The app needs Git 2.40 or later.

The stack is Tauri 2 (Rust) and React with TypeScript. The architecture is described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Build from source

Linux (Fedora or Debian family):

```bash
./scripts/setup-dev.sh
npm run tauri dev
```

Windows: follow the prerequisites in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

Run the checks:

```bash
npm run check
cargo test --workspace
npm test
npm run e2e
```

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). AI coding agents should start with [AGENTS.md](AGENTS.md).

## Licence

MIT. See [LICENSE](LICENSE).
