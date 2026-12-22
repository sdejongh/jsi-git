import { MoveRight } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, CommandPreview, cn, Dialog, Sha, useDialogHandle, VirtualList } from "@/components";
import type { CommitTarget } from "@/extensions";
import type { Draft } from "@/sequencer/draft";
import { oidOf } from "@/sequencer/plan";
import { rebaseCommand } from "@/sequencer/run";

interface Place {
  /** Null for the oldest place of all. */
  after: string | null;
  subject: string;
  isMoved: boolean;
}

/** Chooses the commit that the others will come right after. */
export function MoveDialog({ draft, commits }: { draft: Draft; commits: readonly CommitTarget[] }) {
  const { t } = useTranslation("rewrite-commits");
  const { open, close } = useDialogHandle<{ after: string | null }>();
  const [chosen, setChosen] = useState<Place | null>(null);
  const places = useMemo(() => {
    const moved = new Set(commits.map(({ sha }) => sha));
    const list = draft.items.flatMap((item): Place[] => {
      const oid = oidOf(item);
      const subject = draft.commits.get(oid ?? "")?.commit.subject;
      return oid === null || subject === undefined ? [] : [{ after: oid, subject, isMoved: moved.has(oid) }];
    });
    return [{ after: null, subject: t("move.first"), isMoved: false }, ...list].reverse();
  }, [draft, commits, t]);
  const keyOf = (place: Place) => place.after ?? "start";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("move.title", { count: commits.length, subject: commits[0]?.subject ?? "" })}
      description={t("move.help")}
      onSubmit={() => chosen && close({ after: chosen.after })}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" icon={MoveRight} disabled={!chosen}>
            {t("move.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex h-72 flex-col overflow-hidden rounded-control border border-line">
        <VirtualList
          items={places}
          getKey={keyOf}
          getText={(place) => place.subject}
          label={t("move.label")}
          selectedKeys={chosen ? [keyOf(chosen)] : []}
          onSelectionChange={([key]) =>
            setChosen(places.find((place) => keyOf(place) === key && !place.isMoved) ?? null)
          }
          onActivate={(place) => !place.isMoved && close({ after: place.after })}
          renderRow={({ after, subject, isMoved }) => (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className={cn("min-w-0 flex-1 truncate", (isMoved || after === null) && "text-muted")}>
                {subject}
              </span>
              {isMoved && <Badge tone="accent">{t("move.moving")}</Badge>}
              {after !== null && <Sha value={after} className="text-xs" />}
            </span>
          )}
        />
      </div>
      <CommandPreview className="mt-4" command={rebaseCommand(draft.target, draft.options, true)} />
    </Dialog>
  );
}
