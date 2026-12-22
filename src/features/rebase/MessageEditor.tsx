import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button, Textarea } from "@/components";

/** The message of a commit, changed in place, before anything runs. */
export function MessageEditor({
  value,
  isChanged,
  melds,
  onChange,
  onReset,
  onClose,
}: {
  value: string;
  isChanged: boolean;
  /** Commits melded into this one: the message is that of all of them. */
  melds: number;
  onChange: (message: string) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("rebase");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.setSelectionRange(0, 0);
  }, []);
  const rows = Math.min(12, Math.max(3, value.split("\n").length + 1));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keeps what is typed away from the keys of the list
    <div
      className="border-line border-b bg-sunken px-pad py-2.5 pl-12"
      onKeyDown={(event) => {
        event.stopPropagation();
        const isDone = event.key === "Enter" && (event.ctrlKey || event.metaKey);
        if (event.key !== "Escape" && !isDone) return;
        event.preventDefault();
        onClose();
      }}
    >
      <Textarea
        ref={field}
        rows={rows}
        value={value}
        aria-label={t("message.label")}
        aria-invalid={value.trim() === "" || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-48 text-pretty text-muted text-sm">
          {value.trim() === ""
            ? t("message.empty")
            : melds > 0
              ? t("message.ofGroup", { count: melds + 1 })
              : t("message.help")}
        </p>
        {isChanged && (
          <Button size="sm" variant="ghost" onClick={onReset}>
            {t(melds > 0 ? "message.combine" : "message.restore")}
          </Button>
        )}
        <Button size="sm" onClick={onClose}>
          {t("message.done")}
        </Button>
      </div>
    </div>
  );
}
