import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PullMode } from "@/bindings/PullMode";
import type { PullOptions } from "@/bindings/PullOptions";
import type { RecurseSubmodules } from "@/bindings/RecurseSubmodules";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  Explain,
  Field,
  formatCommand,
  RadioList,
  type RadioOption,
  SkeletonRows,
  useDialogHandle,
} from "@/components";
import { CommitLines, findRef, type PickableRef, RefPicker, useRefs } from "@/components/refs";
import { pullCommand, runPull } from "@/extensions/pull";
import { useBranchComparison } from "@/ipc/branch";
import { getRepositories } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { fetchWith } from "./actions";
import { SubmodulesField } from "./SubmodulesField";

type Choice = PullMode | "configured";
const usual: readonly Choice[] = ["configured", "merge", "rebase"];
const all: readonly Choice[] = [...usual, "fastForwardOnly", "mergeCommit", "rebaseMerges"];

/** Brings the commits of a remote branch into the current one, with the choices git offers. */
export function PullDialog({ repoId, from: initial }: { repoId: RepoId; from?: string }) {
  const { t } = useTranslation("remotes");
  const { open, close } = useDialogHandle();
  const isGuided = useSettings((state) => state.mode === "guided");
  const refs = useRefs(repoId);
  const current = refs.find((ref) => ref.branch?.current)?.branch;
  const [typed, setTyped] = useState(initial);
  const name = typed ?? (current?.upstreamGone ? "" : (current?.upstream ?? ""));
  const from = findRef(refs, name)?.branch;
  const [mode, setMode] = useState<Choice>("configured");
  const [autostash, setAutostash] = useState(false);
  const [prune, setPrune] = useState(false);
  const [tags, setTags] = useState(false);
  const [submodules, setSubmodules] = useState<RecurseSubmodules>();
  const isRemote = useCallback((ref: PickableRef) => ref.kind === "remote", []);
  const comparison = useBranchComparison(repoId, "HEAD", from?.fullName ?? null).data;
  const isUpstream = from !== undefined && from.name === current?.upstream;
  const options: PullOptions = {
    // Without a remote, git also notes that it is the usual one.
    ...(from?.remote && !isUpstream && { remote: from.remote, branch: from.shortName }),
    ...(mode !== "configured" && { mode }),
    ...(autostash && { autostash }),
    ...(prune && { prune }),
    ...(tags && { tags }),
    ...(submodules && { recurseSubmodules: submodules }),
  };
  const ready = from?.remote !== undefined && from.remote !== null;
  const submit = () => {
    const repo = getRepositories().find((it) => it.id === repoId);
    if (!ready || !repo) return;
    close();
    void runPull(repo, options);
  };
  const toOption = (value: Choice): RadioOption<Choice> => ({
    value,
    label: t(`pull.mode.${value}`),
    help: t(`pull.mode.${value}Help`),
  });
  const modes = (
    <RadioList<Choice>
      label={t("pull.how")}
      value={mode}
      onValueChange={setMode}
      options={(isGuided && usual.includes(mode) ? usual : all).map(toOption)}
    />
  );
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("pull.title", { name: current?.name ?? "HEAD" })}
      onSubmit={submit}
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto"
            disabled={!ready}
            onClick={() =>
              from?.remote &&
              void fetchWith(repoId, { remote: from.remote }, formatCommand("fetch", from.remote))
            }
          >
            {t("pull.check")}
          </Button>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("pull.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("pull.explain")}</Explain>
        <Field
          label={t("pull.from")}
          error={name !== "" && !from?.remote ? t("pull.unknown", { name }) : undefined}
        >
          <RefPicker repoId={repoId} value={name} onChange={setTyped} filter={isRemote} />
        </Field>
        {ready && (
          <section aria-live="polite" className="rounded-control border border-line bg-sunken p-3">
            {!comparison ? (
              <SkeletonRows count={1} />
            ) : (
              <>
                <p className="font-medium">{t("pull.incoming", { count: comparison.rightTotal })}</p>
                {comparison.rightTotal > 0 && (
                  <CommitLines
                    commits={comparison.onlyRight}
                    total={comparison.rightTotal}
                    className="mt-2 max-h-32"
                  />
                )}
                <p className="mt-1 text-muted text-sm">
                  {comparison.leftTotal > 0 && comparison.rightTotal > 0
                    ? t("pull.diverged", { count: comparison.leftTotal })
                    : t("pull.lastFetch")}
                </p>
              </>
            )}
          </section>
        )}
        <Field label={t("pull.how")}>{modes}</Field>
        <Checkbox
          checked={autostash}
          onCheckedChange={setAutostash}
          label={t("pull.autostash")}
          help={t("pull.autostashHelp")}
        />
        <Disclosure defaultOpen={false}>
          {isGuided && usual.includes(mode) && (
            <RadioList<Choice>
              label={t("pull.how")}
              value={mode}
              onValueChange={setMode}
              options={all.filter((value) => !usual.includes(value)).map(toOption)}
            />
          )}
          <Checkbox
            checked={prune}
            onCheckedChange={setPrune}
            label={t("fetch.prune")}
            help={t("fetch.pruneHelp")}
          />
          <Checkbox
            checked={tags}
            onCheckedChange={setTags}
            label={t("fetch.allTags")}
            help={t("fetch.allTagsHelp")}
          />
          <SubmodulesField kind="fetch" value={submodules} onChange={setSubmodules} />
        </Disclosure>
        <CommandPreview command={pullCommand(options)} />
      </div>
    </Dialog>
  );
}
