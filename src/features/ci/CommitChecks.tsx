import { useTranslation } from "react-i18next";
import { Checks, WithHosting } from "@/components/forge";
import type { Targets } from "@/extensions";

/** In the detail of a commit: what the platform checked on it. */
export default function CommitChecks({ target: { repoId, commits } }: { target: Targets["commit"] }) {
  const { t } = useTranslation("ci");
  const [commit] = commits;
  if (!commit) return null;
  return (
    <WithHosting repoId={repoId} what={t("what")}>
      {(hosted) => <Checks hosted={hosted} sha={commit.sha} />}
    </WithHosting>
  );
}
