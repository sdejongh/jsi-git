# UX

## Principles
- The next useful action is always visible: a dirty tree shows Commit, a branch behind shows Pull, a conflict shows Resolve.
- Plain words first, git term second. In Guided mode each action has a one-line explanation, and the git command it runs can be shown.
- No dead ends: each error says what happened, why, and offers the action that fixes it.
- Nothing blocks. Long operations show progress, can be cancelled, and other repositories stay usable.
- Undo rather than confirm. Confirm only the irreversible, naming exactly what will be lost.
- Everything reachable by mouse, keyboard and the palette (`Ctrl+K`). Accessibility target WCAG 2.2 AA, visible focus, reduced motion respected.

## Structure
- **Left sidebar**: repositories in user-defined groups, each with branch, change count, ahead/behind, and conflict state. Search, add, clone, create, bulk fetch/pull.
- **Tabs**: open repositories, reorderable, restored at startup.
- **Repository header**: branch switcher, Fetch/Pull/Push with counts, Undo, state banner for operations in progress (merge, rebase, bisect...).
- **Views**: Changes, History, Branches, Stashes, Tags, Files, Pull requests, Issues, and Tools (worktrees, submodules, LFS, bisect, reflog, patches, maintenance, console...).
- **Activity panel**: running operations and git command log.

## Modes
Same features everywhere; density, colour, help and panel layout change. Switching is immediate, in settings or the palette. Mode and theme (light, dark, system) are independent.

| | Guided (default) | Compact | Visual |
|---|---|---|---|
| Inspiration | GitHub Desktop | Linear, Zed | GitKraken |
| Density | Comfortable, 44px rows | Dense, 26px rows | Medium, 34px rows |
| Start view | Changes | Changes and History side by side | Graph |
| Navigation | Labelled; advanced tools grouped under Tools | Icon rail, all tools, shortcut hints | Labelled, branches always visible |
| Layout | One main task at a time, list then detail | Three resizable panes | Graph centred, detail drawer |
| Help | Inline explanations, first-use tips, empty-state guidance | Tooltips only | Tooltips, visual previews |
| Colour | One accent, neutral surfaces | Near-monochrome | Coloured lanes, branches and avatars |
| Drag and drop | Files, reorder | Files, reorder | Also branch onto branch (merge, rebase, ...) |

Every drag-and-drop action has a menu equivalent. Colour is never the only carrier of meaning.
