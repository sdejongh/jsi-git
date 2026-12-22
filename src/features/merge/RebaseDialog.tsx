import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  ErrorState,
  Explain,
  Field,
  SkeletonRows,
  useDialogHandle,
} from "@/components";
import { CommitLines, findRef, type PickableRef, RefPicker, toRevision, useRefs } from "@/components/refs";
import { useBranchComparison } from "@/ipc/branch";
import type { RepoId } from "@/ipc/types";
import { rebase, rebaseCommand } from "./actions";
import { Sketch } from "./Sketch";

/** Replays the commits of the current branch on top of another one. */
export function RebaseDialog({ repoId, onto: initial }: { repoId: RepoId; onto?: string }) {
  const { t } = useTranslation("merge");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const current = refs.find((ref) => ref.branch?.current);
  const name = current?.name ?? "HEAD";
  const [typed, setOnto] = useState(initial ?? "");
  const onto = findRef(refs, typed)?.name ?? typed;
  const revision = toRevision(refs, onto);
  const [autostash, setAutostash] = useState(false);
  const [rebaseMerges, setRebaseMerges] = useState(false);
  const [updateRefs, setUpdateRefs] = useState(false);
  const isOther = useCallback((ref: PickableRef) => !ref.branch?.current, []);
  const { data, error, refetch } = useBranchComparison(repoId, revision || null, "HEAD");
  const moved = data?.rightTotal ?? 0;
  const branch = current?.branch;
  // Those on the server keep their old ids there.
  const pushed = branch?.upstream && !branch.upstreamGone ? Math.max(0, moved - branch.ahead) : 0;
  const isUpToDate = data !== undefined && data.leftTotal === 0;
  const ready = data !== undefined && !isUpToDate;
  const options = {
    ...(autostash && { autostash }),
    ...(rebaseMerges && { rebaseMerges }),
    ...(updateRefs && { updateRefs }),
  };
  const submit = () => {
    if (!ready) return;
    close();
    void rebase(repoId, { name: onto, revision }, options);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("rebase.title", { name })}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("rebase.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("rebase.explain")}</Explain>
        <Field label={t("rebase.onto")}>
          <RefPicker repoId={repoId} value={onto} onChange={setOnto} filter={isOther} />
        </Field>
        {revision !== "" && (
          <section
            aria-live="polite"
            className="rounded-control border border-line bg-sunken p-4 compact:p-3"
          >
            {error ? (
              <ErrorState error={error} onRetry={() => void refetch()} />
            ) : !data ? (
              <SkeletonRows count={2} />
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  {isUpToDate ? (
                    <Sketch kind="none" own={moved} other={0} />
                  ) : (
                    <Sketch
                      kind={moved === 0 ? "fastForward" : "rebase"}
                      own={moved}
                      other={data.leftTotal}
                    />
                  )}
                  <p className="min-w-0 flex-1 basis-60 text-pretty font-semibold">
                    {isUpToDate
                      ? t("rebase.nothing", { name, onto })
                      : moved === 0
                        ? t("rebase.forward", { name, onto })
                        : t("rebase.preview", { count: moved, onto })}
                  </p>
                </div>
                {!isUpToDate && moved > 0 && (
                  <CommitLines commits={data.onlyRight} total={moved} className="mt-3 max-h-36" />
                )}
              </>
            )}
          </section>
        )}
        {ready && pushed > 0 && (
          <Banner tone="warning" title={t("rebase.pushed", { count: pushed })} className="rounded-control">
            {t("rebase.pushedHelp")}
          </Banner>
        )}
        <Checkbox
          checked={autostash}
          onCheckedChange={setAutostash}
          label={t("option.autostash")}
          help={t("option.autostashHelp")}
        />
        <Disclosure defaultOpen={false}>
          <Checkbox
            checked={rebaseMerges}
            onCheckedChange={setRebaseMerges}
            label={t("rebase.merges")}
            help={t("rebase.mergesHelp")}
          />
          <Checkbox
            checked={updateRefs}
            onCheckedChange={setUpdateRefs}
            label={t("rebase.updateRefs")}
            help={t("rebase.updateRefsHelp")}
          />
        </Disclosure>
        <CommandPreview command={rebaseCommand(onto || "…", options)} />
      </div>
    </Dialog>
  );
}
