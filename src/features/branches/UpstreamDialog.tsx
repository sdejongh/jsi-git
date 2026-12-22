import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, CommandPreview, Dialog, Explain, Field, formatCommand, useDialogHandle } from "@/components";
import { findRef, type PickableRef, RefPicker, useRefs } from "@/components/refs";
import type { Branch, RepoId } from "@/ipc/types";
import { follow } from "./actions";

/** Chooses the branch that pull reads and push writes. */
export function UpstreamDialog({ repoId, branch }: { repoId: RepoId; branch: Branch }) {
  const { t } = useTranslation("branches");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const guess = refs.find((ref) => ref.kind === "remote" && ref.branch?.shortName === branch.name)?.name;
  const [typed, setName] = useState<string>();
  const name = typed ?? (branch.upstreamGone ? undefined : branch.upstream) ?? guess ?? "";
  const isRemote = useCallback((ref: PickableRef) => ref.kind === "remote", []);
  const chosen = findRef(refs, name);
  const isKnown = chosen?.kind === "remote";
  const apply = (upstream: string | null) => {
    close();
    void follow(repoId, branch, upstream);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("upstream.title", { name: branch.name })}
      onSubmit={() => isKnown && apply(chosen.fullName)}
      footer={
        <>
          {branch.upstream && (
            <Button variant="ghost" className="mr-auto" onClick={() => apply(null)}>
              {t("upstream.remove")}
            </Button>
          )}
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isKnown || chosen.name === branch.upstream}>
            {t("upstream.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("upstream.explain")}</Explain>
        <Field
          label={t("upstream.label")}
          error={name !== "" && !isKnown ? t("upstream.unknown", { name }) : undefined}
          help={branch.upstreamGone ? t("upstream.goneHelp", { name: branch.upstream }) : t("upstream.help")}
        >
          <RefPicker repoId={repoId} value={name} onChange={setName} filter={isRemote} />
        </Field>
        <CommandPreview command={formatCommand("branch", `--set-upstream-to=${name || "…"}`, branch.name)} />
      </div>
    </Dialog>
  );
}
