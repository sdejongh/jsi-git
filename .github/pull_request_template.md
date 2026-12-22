## Summary

<!-- What does this change do, and why? -->

## Related issue

<!-- For example: Closes #12 -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactoring, no behaviour change
- [ ] Documentation
- [ ] Build or CI

## Checklist

- [ ] `npm run check`, `cargo test --workspace` and `npm test` pass locally
- [ ] New or changed behaviour has tests
- [ ] No git call outside `git_core::runner`, and no shell strings
- [ ] Every user-visible string is in `src/locales/en` and `src/locales/fr`
- [ ] `src/bindings/` was regenerated with `npm run bindings` if Rust DTOs changed
- [ ] `docs/STATUS.md` and `docs/FEATURES.md` are updated if the change affects them
