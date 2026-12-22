import { ArrowRight, GitBranch, ListTree } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import type { RebaseTarget } from "@/bindings/RebaseTarget";
import {
  Banner,
  Button,
  CommandPreview,
  Disclosure,
  EmptyState,
  Explain,
  Field,
  PanelHeader,
  Select,
} from "@/components";
import { guard } from "@/extensions/actions";
import { useBranches } from "@/ipc/branch";
import { getLogPage } from "@/ipc/history";
import { useRepoQuery } from "@/ipc/queries";
import { runRebase } from "@/ipc/rebase";
import type { Branch, Repository } from "@/ipc/types";
import { loadPlan, planOptions, useDrafts } from "@/sequencer/draft";
import { rebaseCommand, runOnHistory, runRecorded } from "@/sequencer/run";
import { OptionsForm } from "./OptionsForm";

const maxCount = 500;

/** The commits of HEAD that a branch does not have, as far as `maxCount`. */
const useOwnCount = (repo: Repository, base: string | null) =>
  useRepoQuery(
    repo.id,
    "refs",
    ["ownCount", repo.headSha, base],
    async () => {
      const scope = { type: "revisions" as const, include: ["HEAD"], exclude: [base as string] };
      return (await getLogPage(repo.id, { scope }, null, maxCount)).rows.length;
    },
    { enabled: base !== null && repo.headSha !== null },
  ).data;

/** The branches worth proposing first: the one followed, then the main ones. */
function sortBranches(branches: readonly Branch[], upstream: string | null): Branch[] {
  const main = new Set(branches.filter(({ isDefault }) => isDefault).map(({ shortName }) => shortName));
  const rank = (branch: Branch) =>
    branch.name === upstream
      ? 0
      : branch.isDefault
        ? 1
        : main.has(branch.shortName)
          ? 2
          : branch.remote
            ? 4
            : 3;
  return branches.filter(({ current }) => !current).sort((a, b) => rank(a) - rank(b));
}

/** Two ways to begin, said in plain words: tidy up one's own commits, or put them on another branch. */
export function StartForm({ repo, onto }: { repo: Repository; onto: string | undefined }) {
  const { t } = useTranslation("rebase");
  const { data } = useBranches(repo.id);
  const branches = useMemo(() => sortBranches(data ?? [], repo.upstream), [data, repo.upstream]);
  if (repo.headSha === null) {
    return <EmptyState icon={ListTree} title={t("start.noCommit")} />;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader title={t("title")} />
      <div className="@container min-h-0 flex-1 overflow-y-auto p-pad">
        <div className="mx-auto flex max-w-[980px] flex-col gap-4">
          <Explain>{t("start.intro")}</Explain>
          <div className="grid items-start gap-4 @min-[760px]:grid-cols-2">
            <Tidy repo={repo} branches={branches} />
            <Replay key={onto} repo={repo} branches={branches} initial={onto} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Card({
  icon: Icon,
  title,
  help,
  children,
}: {
  icon: typeof GitBranch;
  title: string;
  help: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4 compact:p-3">
      <header>
        <h3 className="flex items-center gap-2 font-semibold text-lg">
          <Icon className="size-icon shrink-0 text-muted" aria-hidden />
          {title}
        </h3>
        <p className="mt-1 text-pretty text-muted">{help}</p>
      </header>
      {children}
    </section>
  );
}

const optionOf = (branch: Branch) => ({ value: branch.fullName, label: branch.name, icon: GitBranch });

/** Only the commits change; they stay where they started. */
function Tidy({ repo, branches }: { repo: Repository; branches: readonly Branch[] }) {
  const { t } = useTranslation("rebase");
  const [picked, setPicked] = useState<string>();
  const [isLoading, setLoading] = useState(false);
  const suggested =
    branches.find(({ name }) => name === repo.upstream && repo.ahead > 0) ??
    branches.find((branch) => branch.name !== repo.upstream);
  const since = picked ?? suggested?.fullName ?? null;
  const count = useOwnCount(repo, since);
  const target: RebaseTarget = since === null ? {} : { upstream: since };
  const options: RebaseOptions = since === null ? planOptions : { ...planOptions, keepBase: true };
  const open = () =>
    guard(repo.id, async () => {
      setLoading(true);
      try {
        useDrafts.getState().open(repo.id, await loadPlan(repo.id, target, options));
      } finally {
        setLoading(false);
      }
    });
  return (
    <Card icon={ListTree} title={t("tidy.title")} help={t("tidy.help")}>
      {since !== null && (
        <Field label={t("tidy.since")} help={count === undefined ? undefined : t("tidy.count", { count })}>
          <Select value={since} onValueChange={setPicked} options={branches.map(optionOf)} />
        </Field>
      )}
      <Button
        variant="primary"
        className="self-start"
        loading={isLoading}
        disabled={count === 0}
        onClick={() => void open()}
      >
        {t("tidy.open")}
      </Button>
      <p className="text-muted text-sm">{t("tidy.nothingYet")}</p>
    </Card>
  );
}

/** The commits move onto another branch. */
function Replay({
  repo,
  branches,
  initial,
}: {
  repo: Repository;
  branches: readonly Branch[];
  initial?: string;
}) {
  const { t } = useTranslation("rebase");
  const main = branches.find(({ isDefault }) => isDefault) ?? branches[0];
  const [picked, setPicked] = useState<string | undefined>(initial);
  const [options, setOptions] = useState<RebaseOptions>({ ...planOptions });
  const [isRunning, setRunning] = useState(false);
  const branch = branches.find(({ fullName }) => fullName === picked) ?? main;
  const count = useOwnCount(repo, branch?.fullName ?? null);
  if (!branch) return null;
  const target: RebaseTarget = { upstream: branch.fullName };
  const own = repo.branch ?? "HEAD";
  const run = (work: () => Promise<unknown>) =>
    guard(repo.id, async () => {
      setRunning(true);
      try {
        await work();
      } finally {
        setRunning(false);
      }
    });
  const now = () =>
    run(() =>
      runRecorded(
        repo.id,
        { branch: repo.branch, before: repo.headSha as string, from: branch.sha, onto: branch.sha },
        () =>
          runOnHistory({
            repoId: repo.id,
            title: t("replay.running", { branch: own, onto: branch.name }),
            command: rebaseCommand(target, options, false),
            run: (opId) => runRebase(repo.id, target, options, opId),
            done: t("replay.done", { branch: own, onto: branch.name }),
            upToDate: t("replay.upToDate", { branch: own, onto: branch.name }),
          }),
      ),
    );
  const choose = () =>
    run(async () => {
      const { exec: _, ...planned } = options;
      useDrafts.getState().open(repo.id, await loadPlan(repo.id, target, planned));
    });
  return (
    <Card icon={GitBranch} title={t("replay.title")} help={t("replay.help")}>
      <Field label={t("replay.onto", { branch: own })}>
        <Select value={branch.fullName} onValueChange={setPicked} options={branches.map(optionOf)} />
      </Field>
      {count !== undefined && (
        <p className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="font-medium">{t("replay.commits", { count })}</span>
          <ArrowRight className="size-3.5 text-subtle" aria-hidden />
          <span className="truncate font-medium">{branch.name}</span>
        </p>
      )}
      {repo.upstream && branch.name !== repo.upstream && (count ?? 0) > repo.ahead && (
        <Banner tone="warning" className="rounded-control" title={t("replay.published")}>
          {t("replay.publishedHelp")}
        </Banner>
      )}
      <Disclosure defaultOpen={false} title={t("options.title")}>
        <OptionsForm value={options} onChange={setOptions} isPlan={false} />
      </Disclosure>
      <CommandPreview command={rebaseCommand(target, options, false)} />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" loading={isRunning} onClick={() => void now()}>
          {t("replay.now")}
        </Button>
        <Button disabled={isRunning || count === 0} onClick={() => void choose()}>
          {t("replay.choose")}
        </Button>
      </div>
    </Card>
  );
}
