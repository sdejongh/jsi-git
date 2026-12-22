import { RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { cn } from "../cn";
import { IconButton } from "../Button";
import { Select } from "../Select";
import { type Hosted, keyOfHosted, useChooseHosted } from "./hosted";
import { hostOf, platformNames } from "./platforms";

/** Which repository the screen is about. A choice when several remotes or accounts can serve it. */
export function HostedPicker({
  hosted,
  choices,
  onChoose,
}: {
  hosted: Hosted;
  choices: readonly Hosted[];
  /** What was selected belongs to the other repository. */
  onChoose?: () => void;
}) {
  const { t } = useTranslation("forge");
  const choose = useChooseHosted();
  const name = ({ repo, account }: Hosted) => `${repo.owner}/${repo.name} · ${hostOf(account.webUrl)}`;
  if (choices.length < 2) {
    return (
      <p className="truncate text-muted text-sm" title={platformNames[hosted.account.platform]}>
        {name(hosted)}
      </p>
    );
  }
  return (
    <Select<string>
      size="sm"
      label={t("choose")}
      className="w-full"
      value={keyOfHosted(hosted)}
      onValueChange={(key) => {
        const next = choices.find((item) => keyOfHosted(item) === key);
        if (!next) return;
        onChoose?.();
        choose(next);
      }}
      options={choices.map((item) => ({
        value: keyOfHosted(item),
        label: name(item),
        description: `${item.remote} · ${item.account.login}`,
      }))}
    />
  );
}

export function RefreshButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  const { t } = useTranslation("forge");
  return (
    <IconButton
      icon={({ className }) => <RotateCw className={cn(className, busy && "animate-spin")} aria-hidden />}
      size="sm"
      label={t("refresh")}
      aria-busy={busy || undefined}
      onClick={onClick}
    />
  );
}

/** The text of a search, once the user stops typing: each value is a request. */
export function useSettled(text: string, ms = 400): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === settled) return;
    const timer = setTimeout(() => setSettled(text), text === "" ? 0 : ms);
    return () => clearTimeout(timer);
  }, [text, settled, ms]);
  return settled;
}
