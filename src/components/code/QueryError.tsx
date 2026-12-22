import { CircleSlash } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isErrorKind } from "@/ipc/errorKind";
import { normalizeError } from "@/ipc/errors";
import { EmptyState, ErrorState } from "../Feedback";

/** A failed reading. What this git or this repository cannot do is said as such, with no retry. */
export function QueryError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation("code");
  if (!isErrorKind(error, "unsupported")) return <ErrorState error={error} onRetry={onRetry} />;
  return (
    <EmptyState
      icon={CircleSlash}
      title={t("unsupported.title")}
      description={normalizeError(error).detail}
      guidance={t("unsupported.help")}
    />
  );
}
