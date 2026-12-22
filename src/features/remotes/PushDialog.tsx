import { ArrowRight, TriangleAlert, X } from "lucide-react";
import { type SetStateAction, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PushedRef } from "@/bindings/PushedRef";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushTags } from "@/bindings/PushTags";
import type { RecurseSubmodules } from "@/bindings/RecurseSubmodules";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  Explain,
  Field,
  IconButton,
  Input,
  RadioList,
  Select,
  Textarea,
  useDialogHandle,
} from "@/components";
import { CommitLines, type PickableRef, RefPicker, refIcons, useRefs } from "@/components/refs";
import { runOperation } from "@/extensions";
import { runPull } from "@/extensions/pull";
import { pushCommand } from "@/extensions/push";
import { useBranchComparisons } from "@/ipc/branch";
import { getPushDestination, pushRefs, useRemotes } from "@/ipc/remote";
import { getRepositories } from "@/ipc/repo";
import type { RepoId, Repository } from "@/ipc/types";
import { push } from "./actions";
import {
  effectOf,
  type Force,
  fullDestination,
  type PushItem,
  toLines,
  toPushRefs,
  trackingOf,
  usualPush,
} from "./model";
import { SubmodulesField } from "./SubmodulesField";

type Answer = "pull" | Exclude<Force, "no">;

/** Chooses what goes where, and shows what the server would gain and lose. */
export function PushDialog({
  repoId,
  remote: initialRemote,
  items: initialItems,
}: {
  repoId: RepoId;
  remote: string;
  items: readonly PushItem[];
}) {
  const { t } = useTranslation("remotes");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const remotes = useRemotes(repoId).data ?? [];
  const [remote, setRemote] = useState(initialRemote);
  const [items, setItems] = useState(initialItems);
  const [adding, setAdding] = useState("");
  const [answer, setAnswer] = useState<Answer>();
  const [overwrites, setOverwrites] = useState(false);
  const [follows, setFollows] = useState<boolean>();
  const [tags, setTags] = useState<PushTags>("configured");
  const [atomic, setAtomic] = useState(false);
  const [noVerify, setNoVerify] = useState(false);
  const [serverOptions, setServerOptions] = useState("");
  const [submodules, setSubmodules] = useState<RecurseSubmodules>();
  const [checked, setChecked] = useState<PushedRef[]>();

  const branches = refs.flatMap((ref) => ref.branch ?? []);
  const branchOf = (item: PushItem) => branches.find((branch) => branch.fullName === item.source);
  const tracking = items.map((item) => trackingOf(item, remote, branches));
  const comparisons = useBranchComparisons(
    repoId,
    items.map((item, i) => ({ left: tracking[i]?.fullName ?? null, right: item.source })),
  );
  const effects = items.map((item, i) =>
    effectOf(tracking[i], comparisons[i], item.source.startsWith("refs/tags/")),
  );
  const lost = effects.reduce((sum, effect) => sum + (effect.type === "diverged" ? effect.lost : 0), 0);
  const isDiverged = lost > 0;
  const lostCommits = comparisons.flatMap((comparison, i) =>
    effects[i]?.type === "diverged" ? (comparison?.onlyLeft ?? []) : [],
  );
  const canPull = items.length === 1 && items[0] !== undefined && branchOf(items[0])?.current === true;
  const force: Force = isDiverged && answer && answer !== "pull" ? answer : overwrites ? "yes" : "no";
  // A branch that follows nothing yet should follow the place it is sent to.
  const lacksUpstream = items.some((item) => {
    const branch = branchOf(item);
    return (
      branch !== undefined &&
      (branch.upstream === null || branch.upstreamGone || item.startsFollowing === true)
    );
  });
  const setsUpstream = follows ?? lacksUpstream;
  const pushOptions = toLines(serverOptions);
  const options: PushOptions = {
    ...(tags !== "configured" && { tags }),
    ...(setsUpstream && { setUpstream: true }),
    ...(atomic && { atomic }),
    ...(noVerify && { noVerify }),
    ...(pushOptions.length > 0 && { pushOptions }),
    ...(submodules && { recurseSubmodules: submodules }),
  };
  const planned = items.map((item, i) => ({ ...item, seen: tracking[i]?.sha }));
  const pushed = toPushRefs(
    planned,
    force,
    (item) => effects[items.findIndex((it) => it.source === item.source)]?.type === "diverged",
  );
  const isNamed = items.every((item) => item.destination.trim() !== "");
  const ready =
    (items.length > 0 || tags === "all") && isNamed && (!isDiverged || answer !== undefined || overwrites);

  const isFree = useCallback(
    (ref: PickableRef) => ref.kind !== "remote" && !items.some((item) => item.source === ref.fullName),
    [items],
  );
  const change = (next: SetStateAction<readonly PushItem[]>) => {
    setItems(next);
    setChecked(undefined);
    setAnswer(undefined);
  };
  const pick = async ({ branch, fullName, name }: PickableRef) => {
    setAdding("");
    const item = branch
      ? usualPush(branch, remote, await getPushDestination(repoId, branch.name).catch(() => null))
      : { source: fullName, name, destination: name };
    change((now) => [...now.filter((it) => it.source !== item.source), item]);
  };
  const check = async () => {
    const result = await runOperation({
      repoId,
      title: t("server.asking", { name: remote }),
      command: pushCommand(remote, pushed, { ...options, dryRun: true }),
      run: (opId) => pushRefs(repoId, opId, remote, pushed, { ...options, dryRun: true }),
    });
    setChecked(result?.refs);
  };
  const pullThenPush = async (repo: Repository, branch: string) => {
    if (await runPull(repo, { remote, branch })) await push(repoId, { remote, items, force: "no", options });
  };
  const submit = () => {
    if (!ready) return;
    close();
    if (isDiverged && answer === "pull") {
      const repo = getRepositories().find((it) => it.id === repoId);
      const [from] = tracking;
      if (repo && from) void pullThenPush(repo, from.shortName);
      return;
    }
    void push(repoId, { remote, items: planned, force, options });
  };
  const verb = isDiverged && answer === "pull" ? "pull" : force !== "no" && isDiverged ? "replace" : "push";

  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      size="lg"
      title={t("push.title")}
      onSubmit={submit}
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto"
            disabled={items.length === 0}
            onClick={() => void check()}
          >
            {t("push.check")}
          </Button>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant={verb === "replace" ? "danger" : "primary"} disabled={!ready}>
            {t(`push.submit.${verb}`)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("push.explain")}</Explain>
        {remotes.length > 1 && (
          <Field label={t("push.to")} inline>
            <Select
              value={remote}
              onValueChange={(name) => {
                setRemote(name);
                change(items);
              }}
              options={remotes.map(({ name }) => ({ value: name, label: name }))}
            />
          </Field>
        )}
        <section>
          <div className="mb-1.5 flex gap-2 font-medium">
            <h3 className="flex-1">{t("push.what")}</h3>
            <span className="flex-1 pl-6">{t("push.where", { remote })}</span>
          </div>
          <ul className="mb-2 flex flex-col gap-2">
            {items.map((item, i) => {
              const Icon = refIcons[item.source.startsWith("refs/tags/") ? "tag" : "local"];
              const effect = effects[i] ?? { type: "unknown" as const };
              const answered = checked?.find((ref) => ref.destination === fullDestination(item));
              return (
                <li key={item.source}>
                  <div className="flex items-center gap-2">
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
                      <span className="truncate font-medium" title={item.name}>
                        {item.name}
                      </span>
                    </span>
                    <ArrowRight className="size-icon shrink-0 text-subtle" aria-hidden />
                    <Input
                      mono
                      className="min-w-0 flex-1"
                      aria-label={t("push.destination", { name: item.name })}
                      value={item.destination}
                      onChange={({ target }) =>
                        change(items.map((it) => (it === item ? { ...it, destination: target.value } : it)))
                      }
                    />
                    <IconButton
                      icon={X}
                      size="sm"
                      label={t("push.remove", { name: item.name })}
                      onClick={() => change(items.filter((it) => it !== item))}
                    />
                  </div>
                  <p
                    className={
                      effect.type === "diverged" && !answered
                        ? "pl-7 text-conflict text-sm"
                        : "pl-7 text-muted text-sm"
                    }
                  >
                    {answered
                      ? t(`push.answer.${answered.status}`)
                      : t(`push.effect.${effect.type}`, {
                          count: effect.type === "send" || effect.type === "diverged" ? effect.count : 0,
                          lost: effect.type === "diverged" ? effect.lost : 0,
                        })}
                  </p>
                </li>
              );
            })}
          </ul>
          <RefPicker
            repoId={repoId}
            value={adding}
            onChange={setAdding}
            onPick={(ref) => void pick(ref)}
            filter={isFree}
            label={t("push.add")}
            placeholder={t("push.add")}
          />
        </section>

        {isDiverged && (
          <section className="rounded-control border border-line-control bg-sunken p-3">
            <h3 className="flex items-center gap-2 font-semibold">
              <TriangleAlert className="size-icon shrink-0 text-conflict" aria-hidden />
              {t("push.diverged", { count: lost, remote })}
            </h3>
            <CommitLines commits={lostCommits} total={lost} className="my-2.5 max-h-32" />
            <RadioList<Answer | "none">
              label={t("push.diverged", { count: lost, remote })}
              value={answer ?? "none"}
              onValueChange={(value) => value !== "none" && setAnswer(value)}
              options={[
                {
                  value: "pull",
                  label: t("push.force.pull"),
                  help: canPull ? t("push.force.pullHelp") : t("push.force.pullElsewhere"),
                  disabled: !canPull,
                },
                {
                  value: "withLease",
                  label: t("push.force.withLease"),
                  help: t("push.force.withLeaseHelp", { remote }),
                },
                { value: "yes", label: t("push.force.yes"), help: t("push.force.yesHelp") },
              ]}
            />
          </section>
        )}

        <Checkbox
          checked={setsUpstream}
          onCheckedChange={setFollows}
          label={t("push.follow", { count: Math.max(1, items.length) })}
          help={t("push.followHelp")}
        />
        <Disclosure defaultOpen={false}>
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 compact:gap-y-3">
            <Field label={t("push.tagsLabel")}>
              <Select<PushTags>
                value={tags}
                onValueChange={setTags}
                options={(["configured", "follow", "all", "none"] as const).map((value) => ({
                  value,
                  label: t(`push.tag.${value}`),
                }))}
              />
            </Field>
            <SubmodulesField kind="push" value={submodules} onChange={setSubmodules} />
          </div>
          <Checkbox
            checked={atomic}
            onCheckedChange={setAtomic}
            label={t("push.atomic")}
            help={t("push.atomicHelp")}
          />
          <Checkbox
            checked={noVerify}
            onCheckedChange={setNoVerify}
            label={t("push.noVerify")}
            help={t("push.noVerifyHelp")}
          />
          {!isDiverged && (
            <Checkbox
              checked={overwrites}
              onCheckedChange={setOverwrites}
              label={t("push.overwrite")}
              help={t("push.overwriteHelp")}
            />
          )}
          <Field label={t("push.options")} help={t("push.optionsHelp")}>
            <Textarea
              mono
              rows={2}
              placeholder="ci.skip"
              value={serverOptions}
              onChange={({ target }) => setServerOptions(target.value)}
            />
          </Field>
        </Disclosure>
        <CommandPreview command={pushCommand(remote, pushed, options)} />
      </div>
    </Dialog>
  );
}
