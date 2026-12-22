import { LifeBuoy, RefreshCw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LostCommit } from "@/bindings/LostCommit";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  EmptyState,
  formatRelative,
  IconButton,
  Progress,
  RelativeTime,
  SearchInput,
  Sha,
  VirtualList,
} from "@/components";
import { targetMenuEntries } from "@/extensions";
import type { Repository } from "@/ipc/types";
import { useOperations } from "@/stores/operations";
import { cancelSearch, lostLimit, searchLost, useLost } from "./lost";
import { SplitView } from "./SplitView";
import { StateDetail } from "./StateDetail";

const keyOf = ({ oid }: LostCommit) => oid;

/** Commits that no branch leads to any more, found by reading the whole repository. */
export function LostTab({ repo }: { repo: Repository }) {
  const { t } = useTranslation("recovery");
  const search = useLost((state) => state.searches[repo.id]);
  if (search?.opId) return <Searching repoId={repo.id} opId={search.opId} />;
  if (!search?.commits) {
    return (
      <EmptyState
        icon={LifeBuoy}
        title={t("lost.title")}
        description={t("lost.help")}
        guidance={t("lost.guidance")}
        actions={
          <Button variant="primary" icon={Search} onClick={() => void searchLost(repo.id)}>
            {t("lost.start")}
          </Button>
        }
      />
    );
  }
  return <Found repo={repo} commits={search.commits} />;
}

function Searching({ repoId, opId }: { repoId: string; opId: string }) {
  const { t } = useTranslation("recovery");
  const operation = useOperations((state) => state.operations.find((item) => item.opId === opId));
  return (
    <div className="m-auto flex w-80 max-w-full flex-col items-center gap-3 p-pad text-center" role="status">
      <p className="font-medium">{t("lost.running")}</p>
      <Progress value={operation?.percent ?? null} label={t("lost.running")} />
      <p className="text-muted text-sm">
        {operation?.phase ?? t("lost.reading")}
        {operation?.percent != null && ` ${operation.percent}%`}
      </p>
      <Button onClick={() => cancelSearch(repoId)}>{t("lost.stop")}</Button>
    </div>
  );
}

function Found({ repo, commits }: { repo: Repository; commits: LostCommit[] }) {
  const { t, i18n } = useTranslation("recovery");
  const [text, setText] = useState("");
  const [onlyTips, setOnlyTips] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const shown = useMemo(() => {
    const wanted = text.trim().toLocaleLowerCase();
    return commits.filter(
      ({ oid, subject, authorName, isTip }) =>
        (isTip || !onlyTips) &&
        (oid.startsWith(wanted) || `${subject}\n${authorName}`.toLocaleLowerCase().includes(wanted)),
    );
  }, [commits, text, onlyTips]);
  const current = shown.find(({ oid }) => oid === selected) ?? shown[0];
  const list = (
    <>
      <div className="flex shrink-0 flex-col gap-2 border-line border-b px-pad py-2.5 compact:py-1.5">
        <div className="flex items-center gap-2">
          <SearchInput
            className="min-w-0 flex-1"
            value={text}
            onValueChange={setText}
            label={t("lost.search")}
          />
          <IconButton
            icon={RefreshCw}
            size="sm"
            label={t("lost.again")}
            onClick={() => void searchLost(repo.id)}
          />
        </div>
        <Checkbox
          checked={onlyTips}
          onCheckedChange={setOnlyTips}
          label={t("lost.onlyTips")}
          help={t("lost.onlyTipsHelp")}
        />
      </div>
      {commits.length >= lostLimit && <Banner tone="info" title={t("lost.limit", { count: lostLimit })} />}
      <VirtualList
        items={shown}
        getKey={keyOf}
        getText={({ subject }) => subject}
        getLabel={({ subject, authorName, time }) =>
          [subject, authorName, formatRelative(new Date(time * 1000), Date.now(), i18n.language)].join(", ")
        }
        label={t("lost.list")}
        rowHeight={48}
        selectedKeys={current ? [current.oid] : []}
        onSelectionChange={([key]) => setSelected(key ?? null)}
        contextMenu={([commit]) =>
          commit
            ? targetMenuEntries("commit", {
                repoId: repo.id,
                commits: [{ sha: commit.oid, subject: commit.subject, parents: commit.parents }],
              })
            : []
        }
        empty={<EmptyState icon={LifeBuoy} title={t(commits.length > 0 ? "noMatch" : "lost.none")} />}
        renderRow={({ oid, subject, authorName, time, inReflog }) => (
          <>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate">{subject}</span>
              <span className="block truncate text-muted text-sm">{authorName}</span>
            </span>
            {!inReflog && (
              <Badge tone="modified" className="ml-2">
                {t("lost.fragile")}
              </Badge>
            )}
            <span className="ml-3 flex shrink-0 flex-col items-end leading-tight">
              <RelativeTime value={time * 1000} short className="text-sm text-subtle" />
              <Sha value={oid} className="text-xs" />
            </span>
          </>
        )}
      />
    </>
  );
  return (
    <SplitView id="recovery.lost" list={list}>
      {current ? (
        <StateDetail
          repo={repo}
          oid={current.oid}
          title={current.subject}
          meta={
            <p className="mt-0.5 text-sm text-subtle">
              {t(current.inReflog ? "lost.kept" : "lost.fragileHelp")}
            </p>
          }
          shows="commit"
          canGoBack={false}
        />
      ) : (
        <EmptyState icon={LifeBuoy} title={t("chooseEntry")} />
      )}
    </SplitView>
  );
}
