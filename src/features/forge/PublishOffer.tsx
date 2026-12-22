import { Rocket } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, openDialog } from "@/components";
import { getRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { PublishDialog } from "./PublishDialog";

/** In the dialog that asks for the address of a server: the user may not have one yet. */
export default function PublishOffer({
  repoId,
  onAdded,
}: {
  repoId: RepoId;
  onAdded: (remote: string) => void;
}) {
  const { t } = useTranslation("forge");
  const start = async () => {
    const repo = getRepository(repoId);
    const remote = repo && (await openDialog<string>(<PublishDialog repo={repo} />));
    if (remote) onAdded(remote);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-control border border-line bg-sunken px-3.5 py-3">
      <p className="min-w-0 flex-1 basis-60 text-pretty">
        <span className="block font-medium">{t("publish.offer")}</span>
        <span className="text-muted text-sm">{t("publish.offerHelp")}</span>
      </p>
      <Button icon={Rocket} onClick={() => void start()}>
        {t("publish.create")}
      </Button>
    </div>
  );
}
