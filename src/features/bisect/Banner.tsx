import { Binary } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Banner, Button } from "@/components";
import { navigate } from "@/extensions/actions";
import { useBisectState } from "@/ipc/bisect";
import type { RepoId } from "@/ipc/types";
import { stopSearch } from "./actions";
import { phaseOf } from "./model";
import { viewId } from "./store";
import { Verdicts } from "./Verdicts";

/** Shown on every view while a search is in progress, so that answering is always one click away. */
export default function BisectBanner({ repo }: { repo: { id: RepoId } }) {
  const { t } = useTranslation("bisect");
  const { data: state } = useBisectState(repo.id);
  const phase = state ? phaseOf(state) : null;
  return (
    <Banner
      icon={Binary}
      title={t(
        phase === "found"
          ? "banner.found"
          : phase === "inconclusive"
            ? "banner.inconclusive"
            : "banner.title",
      )}
      className="border-line border-b"
      actions={
        <>
          {state && phase === "testing" && <Verdicts repoId={repo.id} terms={state.terms} size="sm" />}
          <Button size="sm" variant="primary" onClick={() => navigate(viewId, {}, repo.id)}>
            {t("banner.open")}
          </Button>
          <Button size="sm" onClick={() => void stopSearch(repo.id, state ?? null)}>
            {t("stop.button")}
          </Button>
        </>
      }
    >
      {phase === "testing" && state?.steps !== null && state && t("stepsLeft", { count: state.steps ?? 0 })}
    </Banner>
  );
}
