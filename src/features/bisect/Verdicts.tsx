import { Check, CircleHelp, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BisectTerms } from "@/bindings/BisectTerms";
import { Button } from "@/components";
import type { RepoId } from "@/ipc/types";
import { mark } from "./actions";
import { hasCustomTerms } from "./model";
import { useBisectStore } from "./store";

/** "It works", "it does not", "cannot tell": or the words chosen for the search. */
export function Verdicts({
  repoId,
  terms,
  disabled: isDisabled,
  size,
}: {
  repoId: RepoId;
  terms: BisectTerms;
  disabled?: boolean;
  size?: "sm";
}) {
  const { t } = useTranslation("bisect");
  const custom = hasCustomTerms(terms);
  const isMarking = useBisectStore((state) => state.marking[repoId] === true);
  const disabled = isDisabled || isMarking;
  return (
    <>
      <Button size={size} icon={Check} disabled={disabled} onClick={() => void mark(repoId, "good")}>
        {custom ? t("verdict.custom", { term: terms.good }) : t("verdict.good")}
      </Button>
      <Button size={size} icon={X} disabled={disabled} onClick={() => void mark(repoId, "bad")}>
        {custom ? t("verdict.custom", { term: terms.bad }) : t("verdict.bad")}
      </Button>
      <Button
        size={size}
        variant="ghost"
        icon={CircleHelp}
        disabled={disabled}
        onClick={() => void mark(repoId, "skip")}
      >
        {t("verdict.skip")}
      </Button>
    </>
  );
}
