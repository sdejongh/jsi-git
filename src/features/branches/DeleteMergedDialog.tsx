import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  EmptyState,
  Field,
  formatCommand,
  RelativeTime,
  SkeletonRows,
  useDialogHandle,
} from "@/components";
import { findRef, RefPicker, toRevision, useRefs } from "@/components/refs";
import { useMergedBranches } from "@/ipc/branch";
import type { Branch, RepoId } from "@/ipc/types";
import { deleteBranches, deleteOnRemote } from "./actions";
import { keptBecause, mainBranch } from "./model";

/** Lists the branches that have nothing more than another one, to delete them together. */
export function DeleteMergedDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("branches");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const branches = refs.flatMap((ref) => ref.branch ?? []);
  const main = mainBranch(branches);
  const [typed, setInto] = useState<string>();
  const into = typed ?? main?.name ?? "HEAD";
  const target = toRevision(refs, into);
  const { data: merged, error } = useMergedBranches(repoId, target || null);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [withRemote, setWithRemote] = useState(false);

  const reference = findRef(refs, into)?.branch;
  const isReference = (branch: Branch) =>
    branch.shortName === reference?.shortName || branch.shortName === main?.shortName || branch.isDefault;
  const found = branches.filter((branch) => merged?.includes(branch.fullName) && !isReference(branch));
  const local = found.filter((branch) => branch.remote === null && keptBecause(branch) === null);
  const remote = found.filter((branch) => branch.remote !== null);
  const shown = withRemote ? [...local, ...remote] : local;
  const chosen = shown.filter((branch) => !excluded.has(branch.fullName));

  const submit = async () => {
    if (chosen.length === 0) return;
    close();
    const onServer = chosen.filter((branch) => branch.remote !== null);
    if (chosen.length > onServer.length) await deleteBranches(repoId, chosen);
    if (onServer.length > 0) await deleteOnRemote(repoId, onServer);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("merged.title")}
      description={t("merged.help")}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="danger" disabled={chosen.length === 0}>
            {t("merged.submit", { count: chosen.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("merged.into")}>
          <RefPicker repoId={repoId} value={into} onChange={setInto} />
        </Field>
        {!merged && !error ? (
          <SkeletonRows count={3} />
        ) : shown.length === 0 ? (
          <EmptyState title={t("merged.none", { name: into })} className="h-auto py-6" />
        ) : (
          <ul className="max-h-64 overflow-y-auto rounded-control border border-line">
            {shown.map((branch) => (
              <li
                key={branch.fullName}
                className="flex items-center gap-3 border-line border-b px-3 py-1.5 last:border-0 compact:py-1"
              >
                <Checkbox
                  className="min-w-0 flex-1 break-all"
                  checked={!excluded.has(branch.fullName)}
                  onCheckedChange={(checked) => {
                    const next = new Set(excluded);
                    if (checked) next.delete(branch.fullName);
                    else next.add(branch.fullName);
                    setExcluded(next);
                  }}
                  label={branch.name}
                />
                <RelativeTime value={branch.tip.time * 1000} short className="text-sm text-subtle" />
              </li>
            ))}
          </ul>
        )}
        {remote.length > 0 && (
          <Checkbox
            checked={withRemote}
            onCheckedChange={setWithRemote}
            label={t("merged.remote", { count: remote.length })}
            help={t("merged.remoteHelp")}
          />
        )}
        <CommandPreview
          command={formatCommand(
            "branch",
            "--delete",
            ...chosen.filter((branch) => branch.remote === null).map((branch) => branch.name),
          )}
        />
      </div>
    </Dialog>
  );
}
