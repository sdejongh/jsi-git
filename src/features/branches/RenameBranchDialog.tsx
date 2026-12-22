import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Field,
  formatCommand,
  Input,
  useDialogHandle,
} from "@/components";
import { nameProblem, suggestName } from "@/components/refs";
import { pushCommand } from "@/extensions/push";
import { useBranches } from "@/ipc/branch";
import type { Branch, RepoId } from "@/ipc/types";
import { rename, renameRefs } from "./actions";

export function RenameBranchDialog({ repoId, branch }: { repoId: RepoId; branch: Branch }) {
  const { t } = useTranslation("branches");
  const { open, close } = useDialogHandle();
  const branches = useBranches(repoId).data ?? [];
  const [name, setName] = useState(branch.name);
  const [onRemote, setOnRemote] = useState(false);
  const upstream = branches.find((other) => other.name === branch.upstream) ?? null;
  // Its commits would be on no branch of the server any more.
  const isBehind = branch.behind > 0;
  const others = branches.filter((other) => other.remote === null && other.name !== branch.name);
  const problem =
    name === ""
      ? null
      : nameProblem(
          name,
          others.map((other) => other.name),
        );
  const isTakenThere =
    onRemote &&
    upstream !== null &&
    name !== upstream.shortName &&
    branches.some((other) => other.remote === upstream.remote && other.shortName === name);
  const ready = name !== "" && name !== branch.name && problem === null && !isTakenThere;
  const submit = () => {
    if (!ready) return;
    close();
    void rename(repoId, branch, name, onRemote && !isBehind ? upstream : null);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("rename.title", { name: branch.name })}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("rename.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field
          label={t("rename.name")}
          required
          error={
            problem
              ? t(`create.problem.${problem}`, { name })
              : isTakenThere
                ? t("rename.takenRemote", { name, remote: upstream?.remote })
                : undefined
          }
        >
          <Input
            mono
            value={name}
            onChange={(event) => setName(suggestName(event.target.value))}
            onFocus={(event) => event.target.select()}
          />
        </Field>
        {upstream && (
          <Checkbox
            checked={onRemote && !isBehind}
            onCheckedChange={setOnRemote}
            disabled={isBehind}
            label={t("rename.onRemote", { remote: upstream.remote })}
            help={
              isBehind
                ? t("rename.behind", { count: branch.behind, upstream: upstream.name })
                : t("rename.onRemoteHelp", { name: upstream.shortName })
            }
          />
        )}
        {onRemote && upstream && !isBehind && (
          <Banner tone="warning" title={t("rename.warning")} className="rounded-control">
            {t("rename.warningHelp")}
          </Banner>
        )}
        <CommandPreview command={formatCommand("branch", "--move", branch.name, name || "…")} />
        {onRemote && upstream?.remote && !isBehind && (
          <CommandPreview
            className="-mt-2"
            command={pushCommand(upstream.remote, renameRefs(name || "…", upstream), {
              setUpstream: true,
              atomic: true,
            })}
          />
        )}
      </div>
    </Dialog>
  );
}
