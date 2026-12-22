import { Copy, Search } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LargeObject } from "@/bindings/LargeObject";
import { Button, displayPath, EmptyState, Explain, Select, VirtualList } from "@/components";
import { formatBytes } from "@/components/diff/images";
import { runOperation } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { findLargeObjects } from "@/ipc/maint";
import type { RepoId } from "@/ipc/types";

const counts = ["20", "100", "500"];

/** What makes the repository heavy, even if it was deleted since. */
export function LargestTab({ repoId }: { repoId: RepoId }) {
  const { t, i18n } = useTranslation("maintenance");
  const [count, setCount] = useState("20");
  const [items, setItems] = useState<LargeObject[] | null>(null);
  const [isRunning, setRunning] = useState(false);
  const search = async () => {
    setRunning(true);
    const found = await runOperation({
      repoId,
      title: t("largest.running"),
      run: (opId) => findLargeObjects(repoId, Number(count), opId),
      refresh: [],
    });
    setRunning(false);
    if (found) setItems(found);
  };
  const size = (bytes: number) => formatBytes(bytes, i18n.language);
  const most = Math.max(1, ...(items ?? []).map(({ diskSize }) => diskSize));
  const name = ({ paths, oid }: LargeObject) => (paths[0] ? displayPath(paths[0]) : oid);
  return (
    <div className="flex h-full flex-col">
      <div className="mx-auto w-full max-w-[820px] shrink-0 p-pad">
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 basis-72 text-pretty text-muted">{t("largest.help")}</p>
          <Select
            className="w-32"
            label={t("largest.count")}
            value={count}
            onValueChange={setCount}
            options={counts.map((value) => ({ value, label: t("largest.first", { number: value }) }))}
          />
          <Button variant="primary" icon={Search} loading={isRunning} onClick={() => void search()}>
            {t("largest.search")}
          </Button>
        </div>
        {items && items.length > 0 && <Explain className="mt-3">{t("largest.explain")}</Explain>}
      </div>
      {items ? (
        <VirtualList
          className="min-h-0 flex-1 border-line border-t"
          label={t("largest.list")}
          items={items}
          getKey={({ oid }) => oid}
          getText={name}
          getLabel={(item) => t("largest.row", { name: name(item), size: size(item.diskSize) })}
          rowHeight={48}
          contextMenu={([item]) =>
            item
              ? [
                  ...(item.paths[0]
                    ? [
                        {
                          id: "path",
                          label: t("largest.copyPath"),
                          icon: Copy,
                          onSelect: () => void copyText(displayPath(item.paths[0] as string)),
                        },
                      ]
                    : []),
                  {
                    id: "oid",
                    label: t("largest.copyId"),
                    icon: Copy,
                    onSelect: () => void copyText(item.oid),
                  },
                ]
              : []
          }
          empty={<EmptyState title={t("largest.empty")} />}
          renderRow={(item) => (
            <>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate" title={item.paths.map(displayPath).join("\n")}>
                  {name(item)}
                </span>
                {item.paths.length > 1 && (
                  <span className="block truncate text-sm text-subtle">
                    {t("largest.names", { count: item.paths.length - 1 })}
                  </span>
                )}
              </span>
              <span className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-line" aria-hidden>
                <span
                  className="block h-full rounded-full bg-accent"
                  style={{ width: `${(item.diskSize / most) * 100}%` }}
                />
              </span>
              <span className="w-44 shrink-0 text-right leading-tight">
                <span className="block font-medium tabular-nums">{size(item.diskSize)}</span>
                <span className="block text-sm text-subtle tabular-nums">
                  {t("largest.real", { size: size(item.size) })}
                </span>
              </span>
            </>
          )}
        />
      ) : (
        <EmptyState icon={Search} title={t("largest.none")} description={t("largest.noneHelp")} />
      )}
    </div>
  );
}
