import { ArrowDownToLine, Check, CirclePause, FoldVertical, PenLine, SquarePen, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { IconType, MenuEntry, Tone } from "@/components";
import { actionOf, type CommitItem } from "@/sequencer/plan";
import { useSettings } from "@/stores/settings";

/** What the menu of a commit offers. "fixupMessage" is a fixup whose own message remains. */
export const choices = ["pick", "reword", "edit", "squash", "fixup", "fixupMessage", "drop"] as const;
export type RowChoice = (typeof choices)[number];

export const choiceOf = (item: CommitItem): RowChoice =>
  item.action === "fixup" && item.useMessage ? "fixupMessage" : actionOf(item);

const looks: Record<RowChoice, { icon: IconType; tone: Tone; git: string; key: string }> = {
  pick: { icon: Check, tone: "neutral", git: "pick", key: "p" },
  reword: { icon: PenLine, tone: "accent", git: "reword", key: "r" },
  edit: { icon: CirclePause, tone: "modified", git: "edit", key: "e" },
  squash: { icon: FoldVertical, tone: "renamed", git: "squash", key: "s" },
  fixup: { icon: ArrowDownToLine, tone: "renamed", git: "fixup", key: "f" },
  fixupMessage: { icon: SquarePen, tone: "renamed", git: "fixup -C", key: "" },
  drop: { icon: Trash2, tone: "removed", git: "drop", key: "d" },
};

/** Plain words in Guided and Visual; those of git in Compact, whose users type them. */
export function useWords() {
  const { t } = useTranslation("rebase");
  const isCompact = useSettings((state) => state.mode === "compact");
  return (choice: RowChoice) => {
    const { git, ...look } = looks[choice];
    const plain = t(`choice.${choice}`);
    return { ...look, git, label: isCompact ? git : plain, plain, hint: isCompact ? plain : git };
  };
}

export function choiceEntries(
  words: ReturnType<typeof useWords>,
  current: RowChoice | null,
  allowed: readonly RowChoice[],
  onChoose: (choice: RowChoice) => void,
): MenuEntry[] {
  return allowed.map((choice) => {
    const { label, hint, icon, key } = words(choice);
    return {
      id: choice,
      label,
      hint: key ? `${hint} · ${key.toUpperCase()}` : hint,
      icon,
      checked: choice === current,
      danger: choice === "drop",
      onSelect: () => onChoose(choice),
    };
  });
}
