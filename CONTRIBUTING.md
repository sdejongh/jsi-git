# Contributing to JSI Git

Thank you for your interest. JSI Git is in early development, so the codebase changes quickly.

## Before you start

1. Read [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and set up your machine.
2. Read [docs/DECISIONS.md](docs/DECISIONS.md). Those choices are settled. Open an issue before you reopen one.
3. Check [docs/FEATURES.md](docs/FEATURES.md) to see what is planned and what is missing.
4. Look for an existing issue. For a large change, open an issue first.

## Workflow

- Fork the repository, or work on a branch if you have write access.
- Create a branch from `master`, for example `fix/stash-untracked`.
- Keep commits small and coherent. Write each commit message in English, in the imperative mood.
- Open a pull request against `master`. Fill in the pull request template.
- CI runs on every push and pull request. All jobs must pass.

## Rules

These rules come from [AGENTS.md](AGENTS.md). They apply to humans and AI agents.

- Run git only through `git_core::runner`. Do not build shell strings. Do not use libgit2.
- Validate refs and paths. Put `--end-of-options` and `--` in front of user input.
- Destructive operations must take a restore point first.
- Do not edit `src/bindings/` by hand. Run `npm run bindings`.
- Every user-visible string goes in both `src/locales/en/` and `src/locales/fr/`, in the same change.
- Tests run real git on temporary repositories. Never test against a real repository.
- Never write tokens or passwords to logs, settings files or the command log.
- Code, comments, commits and documentation are in English.

## Tests

A pull request is ready when these pass locally:

```bash
npm run check
cargo test --workspace
npm test
```

Run `npm run e2e` when you change the interface flow. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for the details of each suite.

## Licence

By contributing, you agree that your work is released under the MIT licence in [LICENSE](LICENSE).
