import { Search } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LfsMigrateOptions } from "@/bindings/LfsMigrateOptions";
import {
  Banner,
  Button,
  CommandPreview,
  Disclosure,
  Explain,
  Field,
  Input,
  RadioList,
  Select,
  toast,
} from "@/components";
import { runCommand, runOperation } from "@/extensions";
import { useBranches } from "@/ipc/branch";
import { migrateLfs } from "@/ipc/lfs";
import { useStatus } from "@/ipc/status";
import type { RepoId } from "@/ipc/types";
import { migrate, migrateCommand } from "./actions";
import { readPatterns, readReport } from "./model";

type Scope = "unpushed" | "branch" | "everything";

/** Moves files already committed into Git LFS, or back into git, by making their commits again. */
export function MigrateTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("lfs");
  const all = useBranches(repoId).data ?? [];
  const local = all.filter((branch) => branch.remote === null);
  const hasServer = all.some((branch) => branch.remote !== null);
  const status = useStatus(repoId).data;
  // New files are not touched, but git-lfs refuses as soon as a tracked one has changes.
  const isDirty = status?.files.some((file) => file.kind !== "untracked" && file.kind !== "ignored") ?? false;
  const [scope, setScope] = useState<Scope>("unpushed");
  const [chosen, setBranch] = useState<string | null>(null);
  const [direction, setDirection] = useState<"import" | "export">("import");
  const [include, setInclude] = useState("");
  const [exclude, setExclude] = useState("");
  const [report, setReport] = useState<string | null>(null);
  const branch = chosen ?? local.find(({ current }) => current)?.name ?? local[0]?.name ?? "";
  const range: LfsMigrateOptions = {
    ...(scope === "everything" && { everything: true }),
    ...(scope === "branch" && { branches: [branch] }),
  };
  const options: LfsMigrateOptions = {
    ...range,
    include: readPatterns(include),
    ...(exclude.trim() !== "" && { exclude: readPatterns(exclude) }),
  };
  const ready = (options.include?.length ?? 0) > 0 && !isDirty && (scope !== "branch" || branch !== "");
  const look = async () => {
    const found = await runOperation({
      repoId,
      title: t("migrate.looking"),
      command: migrateCommand("info", range),
      run: (opId) => migrateLfs(repoId, opId, "info", range),
      refresh: [],
    });
    if (found === undefined) return;
    setReport(found);
    if (found.trim() === "") toast({ title: t("migrate.nothing") });
  };
  const weights = report === null ? null : readReport(report);
  const scopes: Scope[] = ["unpushed", "branch", "everything"];
  return (
    <form
      className="p-pad"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void migrate(repoId, direction, options, scope !== "unpushed" && hasServer);
      }}
    >
      <div className="mx-auto flex max-w-[720px] flex-col gap-4 compact:gap-3">
        <Explain>{t("migrate.explain")}</Explain>
        <Banner tone="warning" className="rounded-control" title={t("migrate.rewrites")}>
          {t(scope === "unpushed" || !hasServer ? "migrate.rewritesLocal" : "migrate.rewritesPublished")}
        </Banner>
        <Field label={t("migrate.scope")}>
          <RadioList<Scope>
            label={t("migrate.scope")}
            value={scope}
            onValueChange={(value) => {
              setScope(value);
              setReport(null);
            }}
            options={scopes.map((value) => ({
              value,
              label: t(`migrate.${value}`),
              help: t(`migrate.${value}Help`),
            }))}
          />
        </Field>
        {scope === "branch" && (
          <Field label={t("transfer.which")} inline>
            <Select
              className="w-72"
              value={branch}
              onValueChange={setBranch}
              options={local.map(({ name }) => ({ value: name, label: name }))}
            />
          </Field>
        )}
        <section className="flex flex-col gap-2">
          <div>
            <Button icon={Search} onClick={() => void look()}>
              {t("migrate.look")}
            </Button>
          </div>
          {weights ? (
            <table className="w-full text-sm">
              <caption className="sr-only">{t("migrate.weights")}</caption>
              <thead>
                <tr className="border-line border-b text-left text-muted">
                  <th className="py-1 font-medium">{t("migrate.kind")}</th>
                  <th className="py-1 text-right font-medium">{t("migrate.size")}</th>
                  <th className="py-1 text-right font-medium">{t("migrate.count")}</th>
                  <th className="py-1">
                    <span className="sr-only">{t("migrate.choose")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {weights.map(({ pattern, size, files }) => (
                  <tr key={pattern} className="border-line border-b last:border-0">
                    <td className="py-1 font-mono">{pattern}</td>
                    <td className="tabular py-1 text-right">{size}</td>
                    <td className="tabular py-1 text-right text-muted">{files}</td>
                    <td className="py-1 text-right">
                      {pattern.startsWith("*") && pattern !== "*.gitattributes" && (
                        <Button
                          size="sm"
                          disabled={options.include?.includes(pattern)}
                          onClick={() => setInclude([...(options.include ?? []), pattern].join(", "))}
                        >
                          {t("migrate.choose")}
                          <span className="sr-only"> {pattern}</span>
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            report && (
              <pre className="select-text overflow-auto rounded-control border border-line bg-sunken p-3 font-mono text-sm">
                {report}
              </pre>
            )
          )}
        </section>
        <Field label={t("migrate.direction")}>
          <RadioList
            label={t("migrate.direction")}
            value={direction}
            onValueChange={setDirection}
            options={[
              { value: "import", label: t("migrate.import"), help: t("migrate.importHelp") },
              { value: "export", label: t("migrate.export"), help: t("migrate.exportHelp") },
            ]}
          />
        </Field>
        <Field label={t("migrate.include")} help={t("migrate.includeHelp")} required>
          <Input
            mono
            value={include}
            placeholder="*.psd, *.zip"
            onChange={({ target }) => setInclude(target.value)}
          />
        </Field>
        <Disclosure defaultOpen={false}>
          <Field label={t("migrate.exclude")} help={t("migrate.includeHelp")} optional>
            <Input mono value={exclude} onChange={({ target }) => setExclude(target.value)} />
          </Field>
        </Disclosure>
        <CommandPreview command={migrateCommand(direction, options)} />
        {isDirty && (
          <Banner
            tone="info"
            className="rounded-control"
            title={t("migrate.dirty")}
            actions={
              <Button size="sm" onClick={() => void runCommand("stash.create", repoId)}>
                {t("migrate.stash")}
              </Button>
            }
          />
        )}
        <div className="flex pb-2">
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("migrate.submit")}
          </Button>
        </div>
      </div>
    </form>
  );
}
