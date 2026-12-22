import i18n from "i18next";
import type { WorktreeContent } from "@/bindings/WorktreeContent";
import type { ConfirmDestructiveOptions } from "./ConfirmDialog";

/** A longer list says how many more there are. */
const maxListed = 100;

export type LossKind = "changed" | "untracked" | "ignored";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`components:loss.${key}`, values);

/** Whether deleting the folder loses something that no commit of a branch has. */
export const hasLosses = ({ changed, untracked, ignored, onlyHere }: WorktreeContent): boolean =>
  changed.length + untracked.length + ignored.length + onlyHere > 0;

/** What nobody has any more once a folder is deleted, for `confirmDestructive`, the most precious first. */
export function lossesOf(content: Partial<WorktreeContent>): ConfirmDestructiveOptions["losses"] {
  const files = (["changed", "untracked", "ignored"] as const).flatMap((kind: LossKind) =>
    (content[kind] ?? []).map((path) => ({ path, kind })),
  );
  const listed = files.slice(0, maxListed);
  const { onlyHere = 0 } = content;
  return [
    ...(onlyHere > 0 ? [{ key: "commits", label: text("commits", { count: onlyHere }) }] : []),
    ...listed.map(({ path, kind }) => ({
      key: `${kind}:${path}`,
      label: <span className="break-all font-mono text-sm">{path}</span>,
      detail: text(kind),
    })),
    ...(files.length > listed.length
      ? [{ key: "more", label: text("more", { count: files.length - listed.length }) }]
      : []),
  ];
}
