import type { ComponentType } from "react";
import type { PromptAnswer } from "@/bindings/PromptAnswer";
import type { PromptRequest } from "@/bindings/PromptRequest";
import type { IconType } from "@/components/types";
import type { I18nKey } from "@/i18n";
import type { GitError } from "@/ipc/errors";
import type {
  Branch,
  ChangeKind,
  ErrorKind,
  OperationKind,
  Remote,
  RepoGroup,
  RepoId,
  Repository,
  StashEntry,
  Tag,
} from "@/ipc/types";
import type { Mode } from "@/stores/settings";
import type { ViewParams } from "@/stores/workspace";

/* ------------------------------------------------------------------ context */

/** What a contribution knows about the application when it runs. */
export interface AppContext {
  /** The repository of the active tab. */
  repo: Repository | null;
  mode: Mode;
  /** The view on screen, or null when no repository is open. */
  viewId: string | null;
}

export interface RepoContext extends AppContext {
  repo: Repository;
}

/* -------------------------------------------------------------------- views */

export interface ViewProps {
  repoId: RepoId;
  viewId: string;
  /** Given by navigate(). */
  params: ViewParams;
}

interface ViewBase {
  /** Stable, used by navigate(). The ids in src/app/nav/coreViews.ts are reserved for the expected features. */
  id: string;
  /** Defaults to the reserved view with the same id, when there is one. */
  title?: I18nKey;
  icon?: IconType;
  /** One sentence saying what the view is for. Shown in the Tools menu and, in Guided mode, above the view. */
  description?: I18nKey;
  /** "main" is always visible, "tools" goes to the Tools menu, "hidden" is only reached with navigate(). */
  nav?: "main" | "tools" | "hidden";
  order?: number;
  shortcut?: string;
  /** A number next to the title, such as the changed files. A component, so it can use hooks. */
  badge?: ComponentType<{ repoId: RepoId }>;
  /** Hides the view, for example when a program is not installed. */
  when?: (ctx: RepoContext) => boolean;
}

/** One free-form component that fills the view. */
export interface PageView extends ViewBase {
  component: ComponentType<ViewProps>;
}

/**
 * A list and the detail of what is selected in it. The shell places the two for the current mode: side by
 * side in Guided, among three panes in Compact, detail in a drawer in Visual. They share their selection
 * with `useViewSelection(repoId, viewId)`. Start each with a <PanelHeader>.
 */
export interface ListDetailView extends ViewBase {
  list: ComponentType<ViewProps>;
  detail: ComponentType<ViewProps>;
  /** Replaces the text shown when nothing is selected. */
  emptyDetail?: ComponentType<ViewProps>;
}

export type ViewContribution = PageView | ListDetailView;

/* ----------------------------------------------------------------- commands */

interface CommandBase {
  /** "<feature>.<verb>", such as "branch.create". */
  id: string;
  title: I18nKey;
  /** Other words people may type, in any language. */
  keywords?: string[];
  icon?: IconType;
  shortcut?: string;
  danger?: boolean;
  /** Shows the command in the toolbar of Visual mode, in this order. */
  toolbar?: number;
  /** Order in the menu next to the button of the header that fetches, pulls and pushes. */
  syncMenu?: number;
  /** One word for the toolbar, when the title is too long. */
  toolbarTitle?: I18nKey;
}

export interface RepoCommand extends CommandBase {
  /** Needs an open repository. */
  scope: "repo";
  /** Restricts the shortcut to one view. The command stays in the palette. */
  view?: string;
  when?: (ctx: RepoContext) => boolean;
  run: (ctx: RepoContext) => unknown;
}

export interface AppCommand extends CommandBase {
  scope: "app";
  when?: (ctx: AppContext) => boolean;
  run: (ctx: AppContext) => unknown;
}

export type CommandContribution = RepoCommand | AppCommand;

/** A shortcut listed in the cheat sheet that is handled inside a component, such as Space in a list. */
export interface ShortcutNote {
  id: string;
  binding: string;
  title: I18nKey;
}

/* ------------------------------------------------------------------ targets */

export interface CommitTarget {
  sha: string;
  subject: string;
  parents: string[];
}

export interface FileTarget {
  path: string;
  originalPath: string | null;
  /** Null for an untracked file. */
  kind: ChangeKind | null;
}

/**
 * Things that have a context menu, detail tabs, row decorations and drag and drop. The value is what a
 * contribution receives. A feature can add a type by declaration merging:
 *
 *   declare module "@/extensions/types" { interface Targets { worktree: { repoId: RepoId; path: string } } }
 */
export interface Targets {
  repository: { repo: Repository };
  repositoryGroup: { group: RepoGroup };
  /** Several commits when several rows are selected, newest first. */
  commit: { repoId: RepoId; commits: CommitTarget[] };
  branch: { repoId: RepoId; branch: Branch };
  /** Several branches selected together, local or remote. */
  branches: { repoId: RepoId; branches: Branch[] };
  remote: { repoId: RepoId; remote: Remote };
  tag: { repoId: RepoId; tag: Tag };
  /** Several tags selected together. */
  tags: { repoId: RepoId; tags: Tag[] };
  stash: { repoId: RepoId; stash: StashEntry };
  file: {
    repoId: RepoId;
    files: FileTarget[];
    /** Where the files are shown. "revision" comes with `sha`. */
    area: "staged" | "unstaged" | "conflicted" | "revision";
    sha?: string;
  };
}

export type TargetType = keyof Targets;

export interface MenuContribution<K extends TargetType = TargetType> {
  id: string;
  /** Entries are separated by group, in this order: open, edit, git, copy, danger. */
  group: "open" | "edit" | "git" | "copy" | "danger";
  order?: number;
  title: I18nKey | ((target: Targets[K]) => { key: I18nKey; values?: Record<string, unknown> });
  icon?: IconType;
  shortcut?: string;
  when?: (target: Targets[K], ctx: AppContext) => boolean;
  run: (target: Targets[K], ctx: AppContext) => unknown;
}

/** An extra tab in the detail of a target, such as Blame on a file or Notes on a commit. */
export interface DetailTabContribution<K extends TargetType = TargetType> {
  id: string;
  title: I18nKey;
  icon?: IconType;
  order?: number;
  when?: (target: Targets[K], ctx: AppContext) => boolean;
  component: ComponentType<{ target: Targets[K] }>;
}

/** A small mark on a row, such as a CI status on a commit or a lock on a file. Keep it one row high. */
export interface DecorationContribution<K extends TargetType = TargetType> {
  id: string;
  order?: number;
  component: ComponentType<{ target: Targets[K] }>;
}

/** What dropping `source` on `target` can do. Every drop action needs a menu equivalent. */
export interface DropActionContribution<
  S extends TargetType = TargetType,
  T extends TargetType = TargetType,
> {
  id: string;
  source: S;
  target: T;
  /** Both sides are available as {{source}} and {{target}} through `values`. */
  title: I18nKey;
  values?: (source: Targets[S], target: Targets[T]) => Record<string, unknown>;
  icon?: IconType;
  order?: number;
  /** Modes in which it is offered. Defaults to all. Branch on branch is for Visual only. */
  modes?: Mode[];
  /** Also decides whether the target lights up during the drag. */
  when?: (source: Targets[S], target: Targets[T], ctx: AppContext) => boolean;
  run: (source: Targets[S], target: Targets[T], ctx: AppContext) => unknown;
}

/* ------------------------------------------------------------------- others */

export interface SettingsPanelContribution {
  id: string;
  title: I18nKey;
  icon?: IconType;
  order?: number;
  component: ComponentType;
}

/** Shown under the repository header. The component returns null when it has nothing to say. */
export interface BannerContribution {
  id: string;
  order?: number;
  component: ComponentType<{ repo: Repository }>;
}

/** Replaces the generic banner of an operation in progress, for example to add "Edit todo list" to a rebase. */
export interface OperationBannerContribution {
  kind: OperationKind;
  component: ComponentType<{ repo: Repository }>;
}

/** The action offered with an error, such as "Pull, then push" for a rejected push. */
export interface ErrorFixContribution {
  id: string;
  kind: ErrorKind;
  title: I18nKey;
  when?: (error: GitError, ctx: RepoContext) => boolean;
  run: (error: GitError, ctx: RepoContext) => unknown;
}

/**
 * Places a feature leaves in its own screens for others, with what it tells them. A feature can add one by
 * declaration merging, and shows it with `<Slot name="..." />`.
 */
export interface Slots {
  /** Under the list of changes: the commit form. */
  "changes.footer": { repoId: RepoId };
  /** Under "Nothing to commit": other useful actions, as buttons. */
  "changes.clean": { repoId: RepoId };
  /** Under the title of a commit in its details: what to do with it, as buttons. */
  "history.commit": { repoId: RepoId; commit: CommitTarget };
  /** Above the address of a remote to add: other ways to get one. `onAdded` closes the dialog. */
  "remote.add": { repoId: RepoId; onAdded: (remote: string) => void };
  /** Above the address to clone: other ways to choose it. */
  "repository.clone": { url: string; onChoose: (url: string) => void };
  /** Where git asks for a user name: other ways to sign in. `reply` answers the question. */
  "prompt.signIn": { request: PromptRequest; reply: (answer: PromptAnswer) => void };
}

export type SlotName = keyof Slots;

export interface SlotContribution<K extends SlotName = SlotName> {
  id: string;
  order?: number;
  component: ComponentType<Slots[K]>;
}

/** Mounted once for the life of the window: background work, listeners, dialogs opened by the backend. */
export type BackgroundContribution = ComponentType;

/* ----------------------------------------------------------------- manifest */

/** Contributions by target type, each typed with its own target. */
export type ByTarget<C extends { [K in TargetType]: unknown }> = { [K in TargetType]?: C[K][] };
type Menus = { [K in TargetType]: MenuContribution<K> };
type DetailTabs = { [K in TargetType]: DetailTabContribution<K> };
type Decorations = { [K in TargetType]: DecorationContribution<K> };
type SlotContributions = { [K in SlotName]?: SlotContribution<K>[] };

export interface FeatureManifest {
  /** The folder name in src/features. */
  id: string;
  views?: ViewContribution[];
  commands?: CommandContribution[];
  shortcutNotes?: ShortcutNote[];
  menus?: ByTarget<Menus>;
  detailTabs?: ByTarget<DetailTabs>;
  decorations?: ByTarget<Decorations>;
  dropActions?: AnyDropAction[];
  settings?: SettingsPanelContribution[];
  banners?: BannerContribution[];
  operationBanners?: OperationBannerContribution[];
  errorFixes?: ErrorFixContribution[];
  slots?: SlotContributions;
  background?: BackgroundContribution[];
}

/** A drop action whose types were checked by defineDropAction(). */
export type AnyDropAction = DropActionContribution & { readonly __checked?: true };

/** Checks the manifest and keeps its literal types. The default export of every feature.tsx. */
export function defineFeature(manifest: FeatureManifest): FeatureManifest {
  return manifest;
}

/** Types `when` and `run` from the source and target of the action. */
export function defineDropAction<S extends TargetType, T extends TargetType>(
  action: DropActionContribution<S, T>,
): AnyDropAction {
  return action as unknown as AnyDropAction;
}
