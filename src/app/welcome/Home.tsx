import { FolderOpen, FolderX } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/Feedback";
import { Menu } from "@/components/Menu";
import { guard } from "@/extensions/actions";
import { appKey, queryClient } from "@/ipc/queries";
import { forgetRepository, useRegistry } from "@/ipc/repo";
import type { RepoSummary } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";
import { useAddEntries } from "../sidebar/Sidebar";

/** Shown when no repository is open. */
export function Home() {
  const { t } = useTranslation("shell");
  const { data, isPending } = useRegistry();
  const entries = useAddEntries();
  if (isPending) return <main className="flex-1" />;
  return (
    <main className="min-h-0 flex-1">
      <EmptyState
        icon={FolderOpen}
        title={data.repos.length === 0 ? t("home.none") : t("home.choose")}
        description={data.repos.length === 0 ? t("home.noneHelp") : t("home.chooseHelp")}
        actions={
          <Menu
            align="center"
            trigger={<Button variant="primary">{t("sidebar.add")}</Button>}
            entries={entries}
          />
        }
      />
    </main>
  );
}

/** Shown instead of the views when the folder of a repository cannot be found. */
export function MissingRepository({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation("shell");
  const closeTab = useWorkspace((state) => state.closeTab);
  const refresh = () => queryClient.invalidateQueries({ queryKey: appKey("registry") });
  return (
    <main className="min-h-0 flex-1">
      <EmptyState
        icon={FolderX}
        title={t("missing.title", { name: repo.name })}
        description={
          <>
            {t("missing.help")}
            <code className="mt-3 block select-text break-all">{repo.path}</code>
          </>
        }
        actions={
          <>
            <Button variant="primary" onClick={() => void refresh()}>
              {t("missing.retry")}
            </Button>
            <Button
              onClick={() =>
                void guard(repo.id, async () => {
                  await forgetRepository(repo.id);
                  closeTab(repo.id);
                  await refresh();
                })
              }
            >
              {t("sidebar.forget")}
            </Button>
          </>
        }
      />
    </main>
  );
}
