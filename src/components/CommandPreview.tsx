import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "./Button";
import { cn } from "./cn";

/** Quotes one argument for display, "…" being one still to fill in. Never sent to the backend. */
export function quoteArgument(argument: string): string {
  return argument === "…" || /^[\w@%+=:,./~^{}-]+$/.test(argument)
    ? argument
    : `'${argument.replaceAll("'", "'\\''")}'`;
}

/** Builds the text of a command from its arguments, leaving out empty optional ones. */
export function formatCommand(...args: (string | false | null | undefined)[]): string {
  return ["git", ...args.filter((arg): arg is string => typeof arg === "string" && arg !== "")]
    .map(quoteArgument)
    .join(" ");
}

export interface CommandPreviewProps {
  /** Use formatCommand() to build it. Never include a token or password. */
  command: string;
  className?: string;
}

/** Shows the git command an action runs, in every mode: a way to learn git and to check before acting. */
export function CommandPreview({ command, className }: CommandPreviewProps) {
  const { t } = useTranslation("components");
  const [copied, setCopied] = useState(false);
  return (
    <div
      data-command
      className={cn(
        "flex items-center gap-2 rounded-control border border-line bg-sunken py-1 pr-1 pl-3 compact:pl-2",
        className,
      )}
    >
      <span className="sr-only">{t("commandThatRuns")}</span>
      <code className="min-w-0 flex-1 select-text overflow-x-auto whitespace-nowrap py-1 text-muted scroll-hidden">
        <CommandText command={command} />
      </code>
      <IconButton
        icon={copied ? Check : Copy}
        label={copied ? t("copied") : t("copy")}
        size="sm"
        onClick={async () => {
          await navigator.clipboard.writeText(command);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      />
    </div>
  );
}

/** Emphasises the subcommand, which is what a reader looks for. */
export function CommandText({ command }: { command: string }) {
  const match = /^(git )(\S+)(.*)$/s.exec(command);
  if (!match) return command;
  return (
    <>
      {match[1]}
      <span className="font-semibold text-fg">{match[2]}</span>
      {match[3]}
    </>
  );
}
