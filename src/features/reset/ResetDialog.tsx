import { Archive, FileText, GitBranch, type LucideIcon, RotateCcw } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ResetMode } from "@/bindings/ResetMode";
import {
  Badge,
  Banner,
  Button,
  CommandPreview,
  cn,
  Dialog,
  Disclosure,
  ErrorState,
  Field,
  FilePath,
  formatCommand,
  Input,
  RadioList,
  Sha,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { useCommit, useComparison, useDiffFiles } from "@/ipc/history";
import { useRepository } from "@/ipc/repo";
import { resetTo } from "@/ipc/reset";
import { useStatus } from "@/ipc/status";
import type { RepoId, Repository } from "@/ipc/types";
import { usePublished } from "@/sequencer/published";
import { everything } from "@/sequencer/run";
import { explainVersion } from "@/sequencer/version";
import { useSettings } from "@/stores/settings";
import { blockingFiles, type Effect, effects, lostChanges, modes } from "./modes";

/** Moves the branch to a commit. `revision` is null when the user has to say which. */
export function ResetDialog({ repoId, revision }: { repoId: RepoId; revision: string | null }) {
  const repo = useRepository(repoId);
  return repo && <Form repo={repo} revision={revision} />;
}

function Form({ repo, revision }: { repo: Repository; revision: string | null }) {
  const { t } = useTranslation("reset");
  const { open, close } = useDialogHandle();
  const [typed, setTyped] = useState(revision ?? "HEAD~1");
  const wanted = useDeferredValue(typed.trim());
  const target = useCommit(repo.id, wanted || null);
  const oid = target.data?.commit.oid ?? null;
  const [mode, setMode] = useState<ResetMode>("mixed");
  const isGuided = useSettings((state) => state.mode === "guided");
  const branch = repo.branch ?? "HEAD";
  const status = useStatus(repo.id).data;
  const lost = lostChanges(mode, status?.files ?? []);
  const isReady = oid !== null && wanted === typed.trim() && status !== undefined;

  const run = () => {
    if (!isReady || !oid) return;
    close();
    void runOperation({
      repoId: repo.id,
      title: t("running", { branch }),
      command: formatCommand("reset", `--${mode}`, oid.slice(0, 8)),
      run: (opId) => resetTo(repo.id, mode, oid, opId),
      success: t("done", { branch, sha: oid.slice(0, 8) }),
      undoable: true,
      refresh: everything,
      onError: explainVersion,
    });
  };

  const option = (value: ResetMode) => ({
    value,
    label: (
      <>
        {t(`mode.${value}.title`)}
        <code className="ml-2 text-subtle text-xs">--{value}</code>
      </>
    ),
    help: t(`mode.${value}.help`),
  });
  const [usual, rare] = [modes.slice(0, 3), modes.slice(3)];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="lg"
      title={t("title", { branch })}
      onSubmit={run}
      footer={
        <>
          <p className="mr-auto text-pretty text-muted text-sm">{t("undoable")}</p>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button
            type="submit"
            variant={lost.length > 0 ? "danger" : "primary"}
            icon={RotateCcw}
            disabled={!isReady}
          >
            {lost.length > 0 ? t("confirmLoss", { count: lost.length }) : t("confirm", { branch })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        {revision === null ? (
          <Field
            label={t("target")}
            help={target.data?.commit.subject ?? t("targetHelp")}
            error={target.error ? t("unknown") : undefined}
          >
            <Input mono value={typed} onChange={(event) => setTyped(event.target.value)} />
          </Field>
        ) : target.error ? (
          <ErrorState error={target.error} />
        ) : (
          <p className="flex min-w-0 items-center gap-2 rounded-control bg-sunken px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-medium">{target.data?.commit.subject ?? " "}</span>
            <Sha value={revision} className="text-xs" />
          </p>
        )}
        <RadioList label={t("choose")} value={mode} onValueChange={setMode} options={usual.map(option)} />
        <Disclosure title={t("rare")} defaultOpen={!isGuided}>
          <RadioList label={t("choose")} value={mode} onValueChange={setMode} options={rare.map(option)} />
        </Disclosure>
        <Places branch={branch} mode={mode} sha={oid?.slice(0, 8) ?? "…"} />
        {oid && status && (
          <Consequences key={oid} repo={repo} oid={oid} mode={mode} files={status.files} lost={lost} />
        )}
        <CommandPreview command={formatCommand("reset", `--${mode}`, oid?.slice(0, 8) ?? typed)} />
      </div>
    </Dialog>
  );
}

const placeIcons = { branch: GitBranch, staged: Archive, files: FileText } satisfies Record<
  string,
  LucideIcon
>;

/** The three places where a version of the files lives, and what becomes of each. */
function Places({ branch, mode, sha }: { branch: string; mode: ResetMode; sha: string }) {
  const { t } = useTranslation("reset");
  const { staged, files } = effects[mode];
  const place = (name: keyof typeof placeIcons, effect: Effect, text: string) => {
    const Icon = placeIcons[name];
    return (
      <li
        className={cn(
          "flex min-w-0 flex-col gap-1 rounded-control border px-3 py-2",
          effect === "kept" ? "border-line" : "border-accent bg-accent-soft",
        )}
      >
        <span className="flex items-center gap-1.5 font-medium">
          <Icon className="size-4 shrink-0 text-muted" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{t(`place.${name}`, { branch })}</span>
          <Badge tone={effect === "kept" ? "neutral" : "accent"}>
            {t(name === "branch" ? "effect.moves" : `effect.${effect}`)}
          </Badge>
        </span>
        <span className="text-pretty text-muted text-sm">{text}</span>
      </li>
    );
  };
  return (
    <ul aria-label={t("places")} className="grid gap-2 sm:grid-cols-3" aria-live="polite">
      {place("branch", "replaced", t("place.branchHelp", { sha }))}
      {place("staged", staged, t(`staged.${mode}`))}
      {place("files", files, t(`files.${mode}`))}
    </ul>
  );
}

interface ConsequencesProps {
  repo: Repository;
  oid: string;
  mode: ResetMode;
  files: Parameters<typeof lostChanges>[1];
  lost: readonly string[];
}

/** The commits that leave the branch and the files concerned, read before anything changes. */
function Consequences({ repo, oid, mode, files, lost }: ConsequencesProps) {
  const { t } = useTranslation("reset");
  const comparison = useComparison(repo.id, "HEAD", oid).data;
  const different = useDiffFiles(repo.id, { type: "revisions", from: "HEAD", to: oid }).data;
  const leaving = comparison?.onlyLeft ?? [];
  const published = usePublished(
    repo.id,
    leaving.length > 0 ? repo.headSha : null,
    comparison?.mergeBases[0] ?? null,
    leaving.map((commit) => commit.oid),
  ).data;
  if (!comparison || !different) return null;
  const paths = different.map(({ path }) => path);
  const blocking = blockingFiles(mode, files, paths);
  return (
    <div className="flex flex-col gap-2.5">
      {published !== undefined && published.size > 0 && (
        <Banner
          tone="warning"
          className="rounded-control"
          title={t("published.title", { count: published.size })}
        >
          {t("published.help")}
        </Banner>
      )}
      {blocking.length > 0 && (
        <Banner tone="warning" className="rounded-control" title={t("blocked", { count: blocking.length })}>
          {blocking.slice(0, 4).join(", ")}
        </Banner>
      )}
      {lost.length > 0 && (
        <List tone="danger" title={t("lost", { count: lost.length })} total={lost.length}>
          {lost.slice(0, 100).map((path) => (
            <FilePath key={path} path={path} />
          ))}
        </List>
      )}
      {comparison.leftTotal > 0 ? (
        <List title={t("leaving", { count: comparison.leftTotal })} total={comparison.leftTotal}>
          {leaving.slice(0, 100).map((commit) => (
            <span key={commit.oid} className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
              <Sha value={commit.oid} className="text-xs" />
            </span>
          ))}
        </List>
      ) : (
        comparison.rightTotal === 0 && <p className="text-muted">{t("nothingLeaves")}</p>
      )}
      {comparison.rightTotal > 0 && (
        <p className="text-muted">{t("arriving", { count: comparison.rightTotal })}</p>
      )}
      {paths.length > 0 && (
        <List title={t(`different.${mode}`, { count: paths.length })} total={paths.length}>
          {paths.slice(0, 100).map((path) => (
            <FilePath key={path} path={path} />
          ))}
        </List>
      )}
    </div>
  );
}

interface ListProps {
  title: string;
  total: number;
  tone?: "danger";
  children: React.ReactNode[];
}

/** Folded: the number says most, and the names are one click away. What is lost shows at once. */
function List({ title, total, tone, children }: ListProps) {
  const { t } = useTranslation("reset");
  return (
    <details
      open={tone === "danger"}
      className={cn("rounded-control border", tone === "danger" ? "border-danger" : "border-line")}
    >
      <summary
        className={cn(
          "cursor-pointer px-3 py-1.5 font-medium text-sm hover:bg-hover",
          tone === "danger" && "text-danger",
        )}
      >
        {title}
      </summary>
      <ul className="max-h-40 overflow-y-auto border-line border-t px-3 py-1.5 text-sm">
        {children.map((child) => (
          <li key={(child as React.ReactElement).key} className="py-0.5">
            {child}
          </li>
        ))}
        {total > children.length && (
          <li className="py-0.5 text-muted">{t("more", { count: total - children.length })}</li>
        )}
      </ul>
    </details>
  );
}
