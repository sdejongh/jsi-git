import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FsckIssue } from "@/bindings/FsckIssue";
import type { FsckOptions } from "@/bindings/FsckOptions";
import type { FsckReport } from "@/bindings/FsckReport";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Disclosure,
  EmptyState,
  formatCommand,
  Sha,
  VirtualList,
} from "@/components";
import { navigate, runOperation } from "@/extensions";
import { checkIntegrity } from "@/ipc/maint";
import type { RepoId } from "@/ipc/types";

const flags = {
  connectivityOnly: "--connectivity-only",
  strict: "--strict",
  unreachable: "--unreachable",
  noReflogs: "--no-reflogs",
  lostFound: "--lost-found",
} as const satisfies Record<keyof FsckOptions, string>;
type Flag = keyof typeof flags;

/** Problems first, then what is only unused. */
const order: FsckIssue[] = ["error", "missing", "brokenLink", "warning", "notice", "dangling", "unreachable"];
const isUnused = (issue: FsckIssue) => issue === "dangling" || issue === "unreachable";

export function IntegrityTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const [options, setOptions] = useState<FsckOptions>({});
  const [report, setReport] = useState<FsckReport | null>(null);
  const [isRunning, setRunning] = useState(false);
  const check = async () => {
    setRunning(true);
    const found = await runOperation({
      repoId,
      title: t("integrity.running"),
      command: formatCommand(
        "fsck",
        ...(Object.keys(flags) as Flag[]).filter((flag) => options[flag]).map((flag) => flags[flag]),
      ),
      run: (opId) => checkIntegrity(repoId, options, opId),
      refresh: [],
    });
    setRunning(false);
    if (found) setReport(found);
  };
  const findings = [...(report?.findings ?? [])]
    .sort((a, b) => order.indexOf(a.issue) - order.indexOf(b.issue))
    .map((finding, i) => ({ ...finding, key: `${i}` }));
  const hasCommits = findings.some(({ issue, objectKind }) => isUnused(issue) && objectKind === "commit");
  return (
    <div className="flex h-full flex-col">
      <div className="mx-auto flex w-full max-w-[820px] shrink-0 flex-col gap-3 p-pad">
        <div className="flex flex-wrap items-center gap-4">
          <p className="min-w-0 flex-1 basis-72 text-pretty text-muted">{t("integrity.help")}</p>
          <Button variant="primary" icon={ShieldCheck} loading={isRunning} onClick={() => void check()}>
            {t("integrity.check")}
          </Button>
        </div>
        <Disclosure title={t("options")}>
          {(Object.keys(flags) as Flag[]).map((flag) => (
            <Checkbox
              key={flag}
              checked={options[flag] ?? false}
              onCheckedChange={(checked) => setOptions({ ...options, [flag]: checked })}
              label={t(`integrity.${flag}.label`)}
              help={t(`integrity.${flag}.help`)}
            />
          ))}
        </Disclosure>
        {report && !isRunning && (
          <Banner
            className="rounded-control"
            tone={report.isHealthy ? "success" : "danger"}
            title={t(report.isHealthy ? "integrity.healthy" : "integrity.damaged")}
            actions={
              hasCommits && (
                <Button size="sm" onClick={() => navigate("reflog", { tab: "lost" }, repoId)}>
                  {t("unused.look")}
                </Button>
              )
            }
          >
            {t(
              !report.isHealthy
                ? "integrity.damagedHelp"
                : findings.some(({ issue }) => isUnused(issue))
                  ? "integrity.unusedHelp"
                  : "integrity.healthyHelp",
            )}
          </Banner>
        )}
      </div>
      {findings.length > 0 ? (
        <VirtualList
          className="min-h-0 flex-1 border-line border-t"
          label={t("integrity.list")}
          items={findings}
          getKey={({ key }) => key}
          getLabel={({ issue, message }) => `${t(`issue.${issue}`)}: ${message}`}
          renderRow={({ issue, objectKind, oid, message }) => (
            <>
              <span className="w-32 shrink-0">
                <Badge tone={isUnused(issue) ? "neutral" : issue === "notice" ? "accent" : "conflict"}>
                  {t(`issue.${issue}`)}
                </Badge>
              </span>
              <span className="w-20 shrink-0 truncate text-muted text-sm">
                {objectKind && t(`kind.${objectKind}`, { defaultValue: objectKind })}
              </span>
              {oid && <Sha value={oid} />}
              <span className="min-w-0 flex-1 truncate text-sm text-subtle" title={message}>
                {isUnused(issue) ? "" : message}
              </span>
            </>
          )}
        />
      ) : (
        !report && <EmptyState icon={ShieldCheck} title={t("integrity.none")} />
      )}
    </div>
  );
}
