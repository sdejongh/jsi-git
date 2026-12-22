import i18n from "i18next";
import { type ComponentType, type ReactNode, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu } from "@/components/Menu";
import type { TabItem } from "@/components/Tabs";
import type { MenuEntry } from "@/components/types";
import { getAppContext, guard } from "./actions";
import { ErrorBoundary } from "./ErrorBoundary";
import { getRegistry } from "./registry";
import type {
  DecorationContribution,
  DetailTabContribution,
  MenuContribution,
  SlotContribution,
  SlotName,
  Slots,
  Targets,
  TargetType,
} from "./types";

function repoIdOf(target: object): string | null {
  if ("repoId" in target) return target.repoId as string;
  if ("repo" in target) return (target.repo as { id: string }).id;
  return null;
}

/** The entries all features add for a target, ready for <Menu>, <ContextMenu> or a list's `contextMenu`. */
export function targetMenuEntries<K extends TargetType>(type: K, target: Targets[K]): MenuEntry[] {
  const ctx = getAppContext();
  const items = (getRegistry().menus[type] ?? []) as unknown as MenuContribution<K>[];
  const entries: MenuEntry[] = [];
  let group: string | null = null;
  for (const item of items) {
    if (item.when && !item.when(target, ctx)) continue;
    if (group !== null && group !== item.group)
      entries.push({ type: "separator", id: `before-${item.group}` });
    group = item.group;
    const title = typeof item.title === "function" ? item.title(target) : { key: item.title, values: {} };
    entries.push({
      id: item.id,
      label: i18n.t(title.key, title.values ?? {}),
      icon: item.icon,
      shortcut: item.shortcut,
      danger: item.group === "danger",
      onSelect: () => void guard(repoIdOf(target), () => item.run(target, ctx)),
    });
  }
  return entries;
}

export interface TargetMenuProps<K extends TargetType> {
  type: K;
  target: Targets[K];
  /** Entries of the caller, placed before those of the features. */
  before?: () => MenuEntry[];
  children: ReactNode;
}

/** Gives its child the context menu of a target. */
export function TargetMenu<K extends TargetType>({ type, target, before, children }: TargetMenuProps<K>) {
  return (
    <ContextMenu
      entries={() => {
        const own = before?.() ?? [];
        const added = targetMenuEntries(type, target);
        if (own.length === 0 || added.length === 0) return [...own, ...added];
        return [...own, { type: "separator", id: "features" }, ...added];
      }}
    >
      {children}
    </ContextMenu>
  );
}

/** Marks added by features on the row of a target. */
export function Decorations<K extends TargetType>({ type, target }: { type: K; target: Targets[K] }) {
  const items = (getRegistry().decorations[type] ?? []) as unknown as DecorationContribution<K>[];
  return items.map(({ id, component: Component }) => (
    <ErrorBoundary key={id} fallback={null}>
      <Suspense>
        <Component target={target} />
      </Suspense>
    </ErrorBoundary>
  ));
}

/** What other features put in a place left for them. */
export function Slot<K extends SlotName>({ name, ...props }: { name: K } & Slots[K]) {
  const items = (getRegistry().slots[name] ?? []) as unknown as SlotContribution<K>[];
  return items.map(({ id, component }) => {
    const Component = component as ComponentType<object>;
    return (
      <ErrorBoundary key={id}>
        <Suspense>
          <Component {...props} />
        </Suspense>
      </ErrorBoundary>
    );
  });
}

/** Tabs added by features to the detail of a target. Put them after your own in <Tabs>. */
export function useDetailTabs<K extends TargetType>(type: K, target: Targets[K]): TabItem[] {
  const { t } = useTranslation();
  const ctx = getAppContext();
  const items = (getRegistry().detailTabs[type] ?? []) as unknown as DetailTabContribution<K>[];
  return items
    .filter((item) => item.when?.(target, ctx) ?? true)
    .map(({ id, title, icon, component: Component }) => ({
      value: id,
      label: t(title),
      icon,
      content: (
        <ErrorBoundary>
          <Suspense>
            <Component target={target} />
          </Suspense>
        </ErrorBoundary>
      ),
    }));
}
