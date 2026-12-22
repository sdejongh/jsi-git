import { FileInput, MoreHorizontal, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { ConfigScope } from "@/bindings/ConfigScope";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  openDialog,
  PanelHeader,
  SearchInput,
  Select,
  SkeletonRows,
  SplitView,
  VirtualList,
} from "@/components";
import { useConfigEntries } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { deleteSection, describeKey, removeValue } from "./actions";
import { readValue, sectionOf } from "./everyday";
import { IncludeDialog } from "./IncludeDialog";
import { RenameSectionDialog } from "./SectionDialog";
import { AddSettingDialog, EditValueDialog } from "./SettingDialog";

interface Row {
  key: string;
  /** In the order git reads them: the last one wins, for a setting of one value. */
  entries: ConfigEntry[];
}

type Filter = "all" | "includes" | ConfigScope;
const filters: Filter[] = ["all", "local", "global", "system", "worktree", "includes"];
const isInclude = (key: string) => /^include(if\..*)?\.path$/.test(key);

/** Every setting git reads, with the file it comes from. */
export function AllTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("config");
  const { data, error, refetch } = useConfigEntries(repoId);
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const rows = useMemo(() => {
    const byKey = new Map<string, ConfigEntry[]>();
    for (const entry of data ?? []) {
      if (filter === "includes" ? !isInclude(entry.key) : filter !== "all" && entry.scope !== filter)
        continue;
      byKey.set(entry.key, [...(byKey.get(entry.key) ?? []), entry]);
    }
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return [...byKey]
      .map(([key, entries]): Row => ({ key, entries }))
      .filter(({ key, entries }) => {
        const all = [key, describeKey(key), ...entries.map(readValue)].join("\n").toLowerCase();
        return words.every((word) => all.includes(word));
      })
      .sort((a, b) => a.key.localeCompare(b.key));
  }, [data, filter, text]);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows />;
  const row = rows.find(({ key }) => key === selected);
  return (
    <SplitView
      id="config.all"
      list={
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-line border-b px-pad py-2 compact:py-1">
            <div className="w-full">
              <SearchInput value={text} onValueChange={setText} label={t("all.search")} />
            </div>
            <Select
              className="mr-auto w-44"
              label={t("all.filter")}
              value={filter}
              onValueChange={(value) => setFilter(value as Filter)}
              options={filters.map((value) => ({ value, label: t(`all.filters.${value}`) }))}
            />
            <Button
              size="sm"
              icon={Plus}
              onClick={() => void openDialog(<AddSettingDialog repoId={repoId} entries={data} />)}
            >
              {t("add.open")}
            </Button>
            <IconButton
              size="sm"
              icon={FileInput}
              label={t("include.title")}
              onClick={() => void openDialog(<IncludeDialog repoId={repoId} />)}
            />
          </div>
          <VirtualList
            className="min-h-0 flex-1"
            label={t("all.list")}
            items={rows}
            getKey={({ key }) => key}
            getText={({ key }) => key}
            selectedKeys={selected ? [selected] : []}
            onSelectionChange={(_, key) => setSelected(key)}
            empty={<EmptyState title={t("all.noMatch")} />}
            renderRow={({ key, entries }) => {
              const last = entries.at(-1) as ConfigEntry;
              return (
                <div className="flex w-full min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-[3] truncate font-mono text-sm">{key}</span>
                  <span className="min-w-0 flex-[2] truncate font-mono text-muted text-sm">
                    {readValue(last)}
                  </span>
                  <span className="w-20 shrink-0 text-right">
                    <Badge>{t(`scope.short.${last.scope}`)}</Badge>
                  </span>
                </div>
              );
            }}
          />
        </>
      }
    >
      {row ? (
        <Detail repoId={repoId} settingKey={row.key} entries={data} />
      ) : (
        <EmptyState icon={SlidersHorizontal} title={t("all.choose")} guidance={t("all.guidance")} />
      )}
    </SplitView>
  );
}

function Detail({
  repoId,
  settingKey,
  entries,
}: {
  repoId: RepoId;
  settingKey: string;
  entries: readonly ConfigEntry[];
}) {
  const { t } = useTranslation("config");
  const own = entries.filter(({ key }) => key === settingKey);
  const last = own.at(-1);
  if (!last) return null;
  const words = describeKey(settingKey);
  const section = sectionOf(settingKey);
  return (
    <>
      <PanelHeader
        title={settingKey}
        actions={
          <>
            <Button
              size="sm"
              icon={Plus}
              onClick={() =>
                void openDialog(
                  <AddSettingDialog repoId={repoId} entries={entries} initialKey={settingKey} />,
                )
              }
            >
              {t("all.addValue")}
            </Button>
            <Menu
              trigger={<IconButton size="sm" icon={MoreHorizontal} label={t("all.more")} />}
              entries={[
                {
                  id: "rename",
                  label: t("section.renameNamed", { name: section }),
                  icon: Pencil,
                  onSelect: () => void openDialog(<RenameSectionDialog repoId={repoId} entry={last} />),
                },
                {
                  id: "remove",
                  label: t("section.removeNamed", { name: section }),
                  icon: Trash2,
                  danger: true,
                  onSelect: () => void deleteSection(repoId, last, entries),
                },
              ]}
            />
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto p-pad">
        {words !== settingKey && <p className="mb-3 text-muted">{words}</p>}
        <h3 className="mb-2 font-semibold">{t("all.values", { count: own.length })}</h3>
        {own.length > 1 && <p className="mb-3 text-pretty text-muted text-sm">{t("all.order")}</p>}
        <ol className="flex flex-col gap-2">
          {own.map((entry, i) => {
            // Those of the same file, which a change by name would also reach.
            const others = own.filter((other) => other !== entry && other.origin === entry.origin);
            // Settings read from elsewhere, such as the environment, have no file to change.
            const isFile = /^(?:[/~]|[a-zA-Z]:[\\/])/.test(entry.origin);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the same value can be there twice
              <li key={i} className="rounded-control border border-line px-3 py-2 compact:py-1">
                <div className="flex items-start gap-2">
                  <code className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words py-1">
                    {readValue(entry)}
                  </code>
                  {isFile && (
                    <>
                      <IconButton
                        size="sm"
                        icon={Pencil}
                        label={t("all.edit", { value: readValue(entry) })}
                        onClick={() =>
                          void openDialog(<EditValueDialog repoId={repoId} entry={entry} others={others} />)
                        }
                      />
                      <IconButton
                        size="sm"
                        icon={Trash2}
                        label={t("all.remove", { value: readValue(entry) })}
                        onClick={() => void removeValue(repoId, entry, others)}
                      />
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge>{t(`scope.name.${entry.scope}`)}</Badge>
                  {own.length > 1 && i === own.length - 1 && <Badge tone="added">{t("all.last")}</Badge>}
                  {entry.isMasked && <Badge tone="conflict">{t("all.masked")}</Badge>}
                  {entry.runsProgram && <Badge tone="modified">{t("all.program")}</Badge>}
                  <span className="min-w-0 select-text break-all text-sm text-subtle">{entry.origin}</span>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </>
  );
}
