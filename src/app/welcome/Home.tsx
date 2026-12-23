import { FolderOpen, FolderX, ShieldQuestion } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { EmptyState, ErrorState } from "@/components/Feedback";
import { Menu } from "@/components/Menu";
import { guard } from "@/extensions/actions";
import { pickDirectory } from "@/ipc/app";
import { invalidateRepo } from "@/ipc/queries";
import { forgetRepository, refreshRegistry, relocateRepository, useRegistry } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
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
        title={data.repositories.length === 0 ? t("home.none") : t("home.choose")}
        description={data.repositories.length === 0 ? t("home.noneHelp") : t("home.chooseHelp")}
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

/** Shown instead of the views when a repository cannot be read. */
export function UnreadableRepository({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  const retry = () => {
    invalidateRepo(repo.id, []);
    void refreshRegistry();
  };
  if (!repo.missing && !repo.trusted) {
    // Behind the question, which TrustHost asks.
    return (
      <main className="min-h-0 flex-1">
        <EmptyState
          icon={ShieldQuestion}
          title={t("trust.waiting")}
          description={<code className="block select-text break-all">{repo.path}</code>}
        />
      </main>
    );
  }
  if (!repo.missing) {
    return (
      <main className="min-h-0 flex-1">
        <ErrorState error={repo.error} onRetry={retry} />
      </main>
    );
  }
  const relocate = () =>
    guard(repo.id, async () => {
      const path = await pickDirectory(t("missing.locateTitle", { name: repo.name }));
      if (path === null) return;
      await relocateRepository(repo.id, path);
      retry();
    });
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
            <Button variant="primary" onClick={() => void relocate()}>
              {t("missing.locate")}
            </Button>
            <Button onClick={retry}>{t("missing.retry")}</Button>
            <Button onClick={() => void guard(repo.id, () => forgetRepository(repo.id))}>
              {t("sidebar.forget")}
            </Button>
          </>
        }
      />
    </main>
  );
}
