import { useTranslation } from "react-i18next";
import type { Conflict } from "../model/regions";

/** The lines as they were before both changes. */
export function BaseStrip({ conflict, className }: { conflict: Conflict | undefined; className?: string }) {
  const { t } = useTranslation("conflicts");
  const base = conflict?.base ?? null;
  return (
    <section aria-label={t("base.title")} className={className}>
      <h4 className="px-3.5 pt-1.5 font-medium text-muted text-sm compact:px-2.5">{t("base.title")}</h4>
      {base === null || base === "" ? (
        <p className="px-3.5 pb-2 text-muted compact:px-2.5">
          {t(base === null ? "base.unknown" : "base.empty")}
        </p>
      ) : (
        <pre
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard
          tabIndex={0}
          className="max-h-36 select-text overflow-auto px-3.5 pt-0.5 pb-2 text-sm leading-[1.55] compact:px-2.5"
        >
          {base.replace(/\n$/, "")}
        </pre>
      )}
    </section>
  );
}
