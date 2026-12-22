# JSI Git

A cross-platform desktop app for Git, for Windows and Linux. It covers the whole of Git, from daily work to advanced operations, through a visual interface.

> **Status: early development. JSI Git is not usable yet.** Nothing in this repository is a released product. There are no installers and no stable features. See [docs/STATUS.md](docs/STATUS.md) for what is done and what is next.

## Planned features

- Open several repositories at once, with a sidebar and tabs.
- Stage, commit, amend and review diffs, including hunks and lines.
- Branches, tags, merges, rebases, cherry-picks, reverts, stashes and worktrees.
- Commit graph for large histories.
- Remotes: clone, fetch, pull and push, with any Git server.
- Undo for destructive operations, through automatic restore points.
- Integration with GitHub, GitLab and Gitea/Forgejo: pull requests, issues and CI status.
- Interface in English and French, with light and dark themes and three layouts.
- Packages for Windows (`.exe`, `.msi`), AppImage, `.deb` and `.rpm`.

The full list of Git features and their status is in [docs/FEATURES.md](docs/FEATURES.md).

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
