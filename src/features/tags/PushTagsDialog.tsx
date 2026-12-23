import { CircleCheck, TriangleAlert, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PushRef } from "@/bindings/PushRef";
import {
  Button,
  Checkbox,
  CommandPreview,
  confirmDestructive,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  type ListHandle,
  Select,
  SkeletonRows,
  useDialogHandle,
  VirtualList,
} from "@/components";
import { pushCommand } from "@/extensions/push";
import { useTags } from "@/ipc/branch";
import { useServerRefs } from "@/ipc/remote";
import type { RepoId, Tag } from "@/ipc/types";
import { push } from "./actions";
import { type Presence, presenceOf, sortTags } from "./model";

interface Item {
  tag: Tag;
  presence: Presence;
}
const keyOf = ({ tag }: Item) => tag.name;

/** Compares tags with those of the server, then sends the chosen ones. */
export function PushTagsDialog({
  repoId,
  remotes,
  tags: chosenTags,
}: {
  repoId: RepoId;
  remotes: readonly string[];
  tags?: readonly Tag[];
}) {
  const { t } = useTranslation("tags");
  const { open, close } = useDialogHandle();
  const { data: allTags } = useTags(repoId);
  const [remote, setRemote] = useState(remotes.includes("origin") ? "origin" : (remotes[0] ?? ""));
  const { data, error, isFetching, refetch } = useServerRefs(repoId, remote);
  // Changing the remote gives another query, which has to be asked too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refetch` belongs to the remote
  useEffect(() => void refetch(), [remote]);
  const tags = useMemo(() => sortTags(chosenTags ?? allTags ?? [], "date"), [chosenTags, allTags]);
  const items = useMemo(
    () =>
      data &&
      tags
        .map((tag): Item => ({ tag, presence: presenceOf(tag, data.refs) }))
        // Among all of them, those that the server has already are only noise.
        .filter(({ presence }) => chosenTags !== undefined || presence.type !== "same"),
    [tags, data, chosenTags],
  );
  // New ones are ticked at first. Replacing one on the server has to be asked for.
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isTicked = ({ tag, presence }: Item) =>
    presence.type !== "same" && (changed.get(tag.name) ?? presence.type === "missing");
  const list = useRef<ListHandle>(null);
  const firstKey = items?.[0]?.tag.name;
  useEffect(() => {
    // The list comes after the answer of the server: the keyboard starts there, unless it is already in use.
    if (firstKey && document.activeElement?.getAttribute("role") === "dialog") list.current?.reveal(firstKey);
  }, [firstKey]);
  const toggle = (some: readonly Item[]) => {
    const add = some.some((item) => !isTicked(item));
    setChanged(new Map([...changed, ...some.map(({ tag }) => [tag.name, add] as const)]));
  };
  const ticked = (items ?? []).filter(isTicked);
  const replaced = ticked.filter(({ presence }) => presence.type === "different");
  const differs = items?.some(({ presence }) => presence.type === "different") ?? false;
  const isAll = chosenTags === undefined && !differs && ticked.length === items?.length;
  const refs = ticked.map(({ tag, presence }): PushRef => {
    const ref = { source: tag.fullName, destination: tag.fullName };
    return presence.type === "different"
      ? { ...ref, force: { type: "withLease", expected: presence.oid } }
      : ref;
  });
  // One option instead of a very long command.
  const [sent, options] = isAll ? [[], { tags: "all" as const }] : [refs, {}];
  const command = pushCommand(remote, sent, options);
  const submit = async () => {
    if (ticked.length === 0) return;
    close();
    if (replaced.length > 0) {
      const confirmed = await confirmDestructive({
        title: t("push.replaceTitle", { count: replaced.length, remote }),
        description: t("push.replaceHelp", { remote }),
        losses: replaced.map(({ tag, presence }) => ({
          key: tag.name,
          label: tag.name,
          detail: presence.type === "different" ? presence.oid.slice(0, 8) : undefined,
        })),
        lossesTitle: t("push.replaced", { remote }),
        confirmLabel: t("push.replace"),
        command,
      });
      if (!confirmed) return;
    }
    await push(repoId, remote, sent, options, ticked.length, replaced.length > 0);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("push.title", { remote })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={ticked.length === 0}>
            {t("push.submit", { count: ticked.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        {remotes.length > 1 && (
          <Field label={t("push.to")} inline>
            <Select
              value={remote}
              onValueChange={(name) => {
                setRemote(name);
                setChanged(new Map());
              }}
              options={remotes.map((name) => ({ value: name, label: name }))}
            />
          </Field>
        )}
        {error && !isFetching ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !items ? (
          <div aria-live="polite">
            <p className="mb-2 text-muted text-sm">{t("push.asking", { name: remote })}</p>
            <SkeletonRows count={3} />
          </div>
        ) : (
          <div
            className="flex max-h-72 flex-col overflow-hidden rounded-control border border-line"
            style={{ height: items.length === 0 ? 120 : items.length * 34 + 12 }}
          >
            <VirtualList
              handle={list}
              items={items}
              getKey={keyOf}
              getText={keyOf}
              getLabel={(item) =>
                `${item.tag.name}, ${t(`push.state.${item.presence.type}`, { remote })}${isTicked(item) ? `, ${t("push.ticked")}` : ""}`
              }
              label={t("title")}
              selectionMode="multiple"
              onSpace={toggle}
              onActivate={(item) => toggle([item])}
              rowHeight={34}
              empty={<EmptyState icon={CircleCheck} title={t("push.nothing", { remote })} />}
              renderRow={(item) => (
                <>
                  <span className="flex" onPointerDown={(event) => event.stopPropagation()}>
                    <Checkbox
                      checked={isTicked(item)}
                      disabled={item.presence.type === "same"}
                      onCheckedChange={() => toggle([item])}
                      ariaLabel={item.tag.name}
                    />
                  </span>
                  <span className="ml-2.5 min-w-0 flex-1 truncate font-medium">{item.tag.name}</span>
                  <span className="ml-3 flex shrink-0 items-center gap-1.5 text-muted text-sm">
                    {item.presence.type === "different" && (
                      <TriangleAlert className="size-3.5 text-conflict" aria-hidden />
                    )}
                    {item.presence.type === "missing" && <Upload className="size-3.5" aria-hidden />}
                    {t(`push.state.${item.presence.type}`, { remote })}
                  </span>
                </>
              )}
            />
          </div>
        )}
        {differs && <p className="text-pretty text-muted text-sm">{t("push.differs", { remote })}</p>}
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
