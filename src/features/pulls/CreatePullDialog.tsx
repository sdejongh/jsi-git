import { useQuery } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NewPullRequest } from "@/bindings/forge/NewPullRequest";
import type { RepoRef } from "@/bindings/forge/RepoRef";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  Disclosure,
  Field,
  IconButton,
  Input,
  Select,
  useDialogHandle,
} from "@/components";
import {
  browse,
  type Hosted,
  LabelPicker,
  MarkdownInput,
  PeoplePicker,
  Property,
  reportWarnings,
  runOnPlatform,
  useDraft,
  useHosting,
  useWords,
  WithHosting,
} from "@/components/forge";
import { CommitLines } from "@/components/refs";
import { navigate } from "@/extensions";
import { accepted } from "@/extensions/push";
import { useBranchComparison, useBranches } from "@/ipc/branch";
import { createPull, getRepository, refreshPlace, usePlace } from "@/ipc/forge";
import { getPushDestination, pushRefs } from "@/ipc/remote";
import type { Branch, RepoId } from "@/ipc/types";
import { titleOf } from "./model";

const same = (a: RepoRef, b: RepoRef) => a.owner === b.owner && a.name === b.name;
const nameOf = ({ owner, name }: RepoRef) => `${owner}/${name}`;
const none: Branch[] = [];

/** Proposes a branch. Gives the number of what was created. */
export function CreatePullDialog({ repoId, branch }: { repoId: RepoId; branch?: string }) {
  const { t } = useTranslation("pulls");
  const { open, close } = useDialogHandle<number>();
  const hosting = useHosting(repoId);
  if (hosting.type === "ready")
    return <Form hosted={hosting.hosted} choices={hosting.choices} branch={branch} />;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()} title={t("command.create")}>
      <WithHosting repoId={repoId} what={t("what")}>
        {() => null}
      </WithHosting>
    </Dialog>
  );
}

function Form({
  hosted,
  choices,
  branch,
}: {
  hosted: Hosted;
  choices: Hosted[];
  branch: string | undefined;
}) {
  const { t } = useTranslation("pulls");
  const { repoId, account, accountId } = hosted;
  const { open, close } = useDialogHandle<number>();
  const words = useWords(account.platform);
  const branches = useBranches(repoId).data ?? none;
  const locals = branches.filter((item) => item.remote === null);
  const [chosenSource, setSource] = useState(branch);
  const source = chosenSource ?? locals.find((item) => item.current)?.name;
  const from = locals.find((item) => item.name === source);

  // The repositories that this account knows: a copy sends its branches to the original.
  const { data: destination } = useQuery({
    queryKey: ["pushDestination", repoId, source, from?.upstream],
    queryFn: () => getPushDestination(repoId, source as string),
    enabled: source !== undefined,
    gcTime: 0,
  });
  const mine = choices.filter((item) => item.accountId === accountId);
  const [chosenOrigin, setOrigin] = useState<string>();
  const origin =
    mine.find((item) => item.remote === chosenOrigin) ??
    mine.find((item) => destination?.isConfigured && item.remote === destination.remote) ??
    hosted;
  const { data: repository } = usePlace(origin, ["repository"], getRepository);
  const slash = repository?.parent?.lastIndexOf("/") ?? -1;
  const parent: RepoRef | null =
    repository?.parent && slash > 0
      ? { owner: repository.parent.slice(0, slash), name: repository.parent.slice(slash + 1) }
      : null;
  const bases = [hosted.repo, ...mine.map(({ repo }) => repo), ...(parent ? [parent] : [])].filter(
    (repo, index, all) => all.findIndex((other) => same(other, repo)) === index,
  );
  const [chosenBase, setBase] = useState<string>();
  const base =
    bases.find((repo) => nameOf(repo) === (chosenBase ?? repository?.parent)) ?? bases[0] ?? hosted.repo;
  const place = { accountId, repo: base };
  const { data: baseRepository } = usePlace(place, ["repository"], getRepository);
  const baseRemote = mine.find(({ repo }) => same(repo, base))?.remote;
  const targets = branches.filter((item) => baseRemote !== undefined && item.remote === baseRemote);
  const [chosenTarget, setTarget] = useState<string>();
  const target =
    chosenTarget ??
    baseRepository?.defaultBranch ??
    targets.find((item) => item.isDefault)?.shortName ??
    (targets.some((item) => item.shortName === "main") ? "main" : (targets[0]?.shortName ?? ""));
  const targetRef = targets.find((item) => item.shortName === target);

  const { data: comparison } = useBranchComparison(
    repoId,
    targetRef?.fullName ?? null,
    from?.fullName ?? null,
  );
  const remoteTip = branches.find((item) => item.remote === origin.remote && item.shortName === source);
  const mustPush = from !== undefined && remoteTip?.sha !== from.sha;
  const isSameBranch = same(origin.repo, base) && source === target;
  const isEmpty = isSameBranch || comparison?.rightTotal === 0;

  const [only] = comparison?.onlyRight ?? [];
  const suggestion = comparison?.rightTotal === 1 && only ? only.subject : source ? titleOf(source) : "";
  const key = `${accountId}/${nameOf(base)}/new-pull/${source}`;
  const [typedTitle, setTitle] = useState<string>();
  const title = typedTitle ?? suggestion;
  const [body, setBody] = useDraft(key);
  const [draft, setDraft] = useState(false);
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [labels, setLabels] = useState<string[]>([]);
  const ready = from !== undefined && target !== "" && title.trim() !== "" && !isEmpty;

  const submit = async () => {
    if (!ready || !source) return;
    close();
    const created: NewPullRequest = {
      title: title.trim(),
      body,
      sourceBranch: source,
      sourceRepo: same(origin.repo, base) ? null : origin.repo,
      targetBranch: target,
      draft,
      reviewers,
      labels,
    };
    const result = await runOnPlatform({
      place: { ...place, repoId },
      title: t("create.running", { ...words, name: source }),
      run: async (opId) => {
        if (mustPush) {
          const ref = `refs/heads/${source}`;
          const options = { setUpstream: from.upstream === null };
          accepted(await pushRefs(repoId, opId, origin.remote, [{ source: ref, destination: ref }], options));
        }
        return createPull(place, created);
      },
      success: ({ pullRequest }) => t("create.done", { ...words, title: pullRequest.title }),
      reads: [["pulls"], ["ci"]],
      refresh: ["refs", "config"],
    });
    if (!result) return;
    setBody("");
    reportWarnings(result.warnings);
    const { number, webUrl } = result.pullRequest;
    if (same(base, hosted.repo)) navigate("pulls", { number }, repoId);
    else await browse(webUrl);
    void refreshPlace(place, "pulls");
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("create.title", words)}
      description={t("create.help", { ...words, target: target || "…" })}
      size="lg"
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t(mustPush ? "create.submitPush" : "create.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("create.source")}>
            <Select<string>
              value={source}
              onValueChange={setSource}
              options={locals.map(({ name }) => ({ value: name, label: name }))}
            />
          </Field>
          <Field label={t("create.target")}>
            {targets.length > 0 ? (
              <Select<string>
                value={target}
                onValueChange={setTarget}
                options={targets.map(({ shortName }) => ({ value: shortName, label: shortName }))}
              />
            ) : (
              <Input mono value={target} onChange={(event) => setTarget(event.target.value)} />
            )}
          </Field>
          {mine.length > 1 && (
            <Field label={t("create.origin")}>
              <Select<string>
                value={origin.remote}
                onValueChange={setOrigin}
                options={mine.map(({ remote, repo }) => ({
                  value: remote,
                  label: remote,
                  description: nameOf(repo),
                }))}
              />
            </Field>
          )}
          {bases.length > 1 && (
            <Field label={t("create.base")}>
              <Select<string>
                value={nameOf(base)}
                onValueChange={(name) => {
                  setBase(name);
                  setTarget(undefined);
                }}
                options={bases.map((repo) => ({ value: nameOf(repo), label: nameOf(repo) }))}
              />
            </Field>
          )}
        </div>
        {isEmpty ? (
          <Banner tone="warning" title={t("create.nothing", { target })} className="rounded-control">
            {t("create.nothingHelp")}
          </Banner>
        ) : (
          comparison && (
            <Disclosure title={t("create.commits", { count: comparison.rightTotal })} defaultOpen={false}>
              <CommitLines commits={comparison.onlyRight} total={comparison.rightTotal} />
            </Disclosure>
          )
        )}
        <Field label={t("create.name")} required>
          <Input value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label={t("create.body")} help={t("create.bodyHelp")} optional>
          <MarkdownInput
            value={body}
            onChange={setBody}
            base={baseRepository?.webUrl ?? account.webUrl}
            label={t("create.body")}
            rows={6}
            onSubmit={() => void submit()}
          />
        </Field>
        <div>
          {account.capabilities.reviewers && (
            <Property
              name={t("reviewers")}
              action={
                <PeoplePicker
                  hosted={{ ...hosted, repo: base }}
                  chosen={reviewers}
                  onChange={setReviewers}
                  label={t("create.reviewers")}
                  trigger={
                    <IconButton icon={Pencil} size="sm" label={t("create.reviewers")} tooltip={false} />
                  }
                />
              }
            >
              {reviewers.length === 0 ? <None /> : reviewers.join(", ")}
            </Property>
          )}
          <Property
            name={t("forge:labels.title")}
            action={
              <LabelPicker
                hosted={{ ...hosted, repo: base }}
                chosen={labels}
                onChange={setLabels}
                trigger={
                  <IconButton icon={Pencil} size="sm" label={t("forge:labels.edit")} tooltip={false} />
                }
              />
            }
          >
            {labels.length === 0 ? <None /> : labels.map((label) => <Badge key={label}>{label}</Badge>)}
          </Property>
        </div>
        {account.capabilities.draftPullRequests && (
          <Checkbox
            checked={draft}
            onCheckedChange={setDraft}
            label={t("create.draft")}
            help={t("create.draftHelp")}
          />
        )}
        {mustPush && (
          <p className="text-muted text-sm">{t("create.pushes", { name: source, remote: origin.remote })}</p>
        )}
      </div>
    </Dialog>
  );
}

function None() {
  const { t } = useTranslation("forge");
  return <span className="text-subtle">{t("none")}</span>;
}
