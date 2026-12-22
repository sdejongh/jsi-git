import { Cherry, Undo2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { EmptyCommits } from "@/bindings/EmptyCommits";
import type { FavoredSide } from "@/bindings/FavoredSide";
import {
  Badge,
  Button,
  Checkbox,
  CommandPreview,
  cn,
  Dialog,
  Disclosure,
  Explain,
  Field,
  RadioList,
  Select,
  Sha,
  Textarea,
  useDialogHandle,
} from "@/components";
import type { CommitTarget } from "@/extensions";
import { useBranches } from "@/ipc/branch";
import { useCommit } from "@/ipc/history";
import { useRepository } from "@/ipc/repo";
import type { Branch, RepoId } from "@/ipc/types";
import { useGitAtLeast } from "@/sequencer/version";
import { type Choice, commandOf, inOrder, type Kind, type Options } from "./actions";

interface PickDialogProps {
  repoId: RepoId;
  kind: Kind;
  commits: readonly CommitTarget[];
  initialBranch?: Branch;
}

type Favor = FavoredSide | "none";

/** The options of a cherry-pick or a revert. Resolves with them. */
export function PickDialog({ repoId, kind, commits, initialBranch }: PickDialogProps) {
  const { t } = useTranslation("pick");
  const { open, close } = useDialogHandle<Choice>();
  const repo = useRepository(repoId);
  const branches = (useBranches(repoId).data ?? []).filter(({ remote }) => remote === null);
  const current = branches.find((branch) => branch.current);
  const [name, setName] = useState(initialBranch?.fullName);
  const chosen = branches.find((branch) => branch.fullName === name) ?? current ?? null;
  const [options, setOptions] = useState<Options>({});
  const canSkip = useGitAtLeast(2, 45);
  const set = (values: Options) => setOptions({ ...options, ...values });
  const isPick = kind === "pick";
  const count = commits.length;
  const merges = commits.filter(({ parents }) => parents.length > 1);
  const needsParent = merges.length > 0 && options.mainline === undefined;
  const flag = (key: "noCommit" | "recordOrigin" | "signoff" | "fastForward") => (
    <Checkbox
      checked={options[key] ?? false}
      onCheckedChange={(checked) => set({ [key]: checked })}
      label={t(`option.${key}`)}
      help={t(`option.${key}Help`)}
    />
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t(`${kind}.title`, { count })}
      onSubmit={() => !needsParent && close({ branch: chosen, options })}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button
            type="submit"
            variant="primary"
            icon={isPick ? Cherry : Undo2}
            disabled={needsParent}
            title={needsParent ? t("parent.needed") : undefined}
          >
            {t(`${kind}.confirm`, { count })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t(`${kind}.explain`)}</Explain>
        <ol
          aria-label={t("order")}
          className="max-h-44 divide-y divide-line overflow-y-auto rounded-control border border-line"
        >
          {inOrder(kind, commits).map(({ sha, subject, parents }) => (
            <li key={sha} className="flex min-h-row items-center gap-2 px-2.5">
              <span className="min-w-0 flex-1 truncate">{subject}</span>
              {parents.length > 1 && <Badge>{t("merge")}</Badge>}
              <Sha value={sha} className="text-xs" />
            </li>
          ))}
        </ol>
        <Field
          label={t("onto")}
          help={chosen && !chosen.current ? t("switches", { branch: chosen.shortName }) : undefined}
          inline
        >
          {branches.length > 0 && current ? (
            <Select
              className="w-72"
              value={chosen?.fullName ?? ""}
              onValueChange={setName}
              options={branches.map((branch) => ({
                value: branch.fullName,
                label: branch.shortName,
                description: branch.current ? t("current") : undefined,
              }))}
            />
          ) : (
            <span className="text-muted">{repo?.headSha?.slice(0, 8)}</span>
          )}
        </Field>
        {merges.length > 0 && (
          <Parents
            repoId={repoId}
            kind={kind}
            merges={merges}
            value={options.mainline}
            onChange={(mainline) => set({ mainline })}
          />
        )}
        {flag("noCommit")}
        {isPick && !options.noCommit && flag("recordOrigin")}
        <Disclosure defaultOpen={false}>
          {count === 1 && !options.noCommit && (
            <Field label={t("message")} help={t("messageHelp")} optional>
              <Textarea
                rows={3}
                value={options.message ?? ""}
                onChange={(event) =>
                  set({ message: event.target.value.trim() ? event.target.value : undefined })
                }
              />
            </Field>
          )}
          {isPick && (
            <Field
              label={t("empty.label")}
              help={canSkip ? t("empty.help") : t("empty.version", { version: "2.45" })}
              inline
            >
              <Select<EmptyCommits>
                className="w-56"
                value={options.empty ?? "stop"}
                onValueChange={(empty) => set({ empty })}
                options={(["stop", "skip", "keep"] as const)
                  .filter((empty) => canSkip || empty !== "skip")
                  .map((empty) => ({ value: empty, label: t(`empty.${empty}`) }))}
              />
            </Field>
          )}
          <Field label={t("favor.label")} help={t("favor.help")} inline>
            <Select<Favor>
              className="w-56"
              value={options.strategy?.favor ?? "none"}
              onValueChange={(favor) => set({ strategy: favor === "none" ? undefined : { favor } })}
              options={(["none", "ours", "theirs"] as const).map((favor) => ({
                value: favor,
                label: t(`favor.${favor}`),
              }))}
            />
          </Field>
          {flag("signoff")}
          {isPick && !options.noCommit && flag("fastForward")}
        </Disclosure>
        <CommandPreview command={commandOf(kind, commits, options)} />
      </div>
    </Dialog>
  );
}

interface ParentsProps {
  repoId: RepoId;
  kind: Kind;
  merges: readonly CommitTarget[];
  value: number | undefined;
  onChange: (mainline: number) => void;
}

/**
 * A merge has several parents, so its changes depend on the one it is compared to. The choice says what each
 * would bring, because numbers alone tell nothing.
 */
function Parents({ repoId, kind, merges, value, onChange }: ParentsProps) {
  const { t } = useTranslation("pick");
  const [first] = merges;
  const most = Math.min(...merges.map(({ parents }) => parents.length));
  return (
    <section className="rounded-control border border-line p-3">
      <h3 className="font-medium">{t("parent.title", { count: merges.length })}</h3>
      <p className="mt-0.5 mb-2.5 text-pretty text-muted text-sm">{t(`parent.${kind}Help`)}</p>
      <RadioList
        label={t("parent.title", { count: merges.length })}
        value={String(value ?? "")}
        onValueChange={(next) => onChange(Number(next))}
        options={Array.from({ length: most }, (_, i) => ({
          value: String(i + 1),
          label: t(i === 0 ? "parent.first" : "parent.other", { number: i + 1 }),
          help:
            merges.length === 1 ? (
              <Parent repoId={repoId} oid={first?.parents[i] ?? ""} number={i + 1} />
            ) : (
              t(i === 0 ? "parent.firstHelp" : "parent.otherHelp")
            ),
        }))}
      />
    </section>
  );
}

function Parent({ repoId, oid, number }: { repoId: RepoId; oid: string; number: number }) {
  const { t } = useTranslation("pick");
  const { data } = useCommit(repoId, oid);
  return (
    <span className="block">
      {t(number === 1 ? "parent.firstHelp" : "parent.otherHelp")}{" "}
      <span className={cn(!data && "invisible")}>
        {t("parent.is", { number, subject: data?.commit.subject ?? "", sha: oid.slice(0, 8) })}
      </span>
    </span>
  );
}
