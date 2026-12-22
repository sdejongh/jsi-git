import type { TFunction } from "i18next";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DescribedSide, OperationInfo, Side, SideName } from "./model/sides";

export interface NamedSide {
  /** Short enough for a button: a branch, or the start of the message of a commit. */
  short: string;
  /** The same with the id of the commit, for titles and tooltips. */
  full: string;
  /** What the side corresponds to, in one sentence. */
  role: string;
}

export type SideNames = Record<Side, NamedSide>;

const maxSubject = 34;

function commitText(t: TFunction<"conflicts">, oid: string, subject: string | null) {
  const id = oid.slice(0, 8);
  if (!subject) return { short: id, full: id };
  const cut = subject.length > maxSubject ? `${subject.slice(0, maxSubject).trimEnd()}…` : subject;
  return { short: t("name.quoted", { text: cut }), full: `${t("name.quoted", { text: subject })} ${id}` };
}

function nameText(t: TFunction<"conflicts">, name: SideName): { short: string; full: string } {
  const same = (text: string) => ({ short: text, full: text });
  switch (name.type) {
    case "branch":
      return same(name.name);
    case "commit":
      return commitText(t, name.oid, name.subject);
    case "beforeCommit": {
      const { short, full } = commitText(t, name.oid, name.subject);
      return { short: t("name.before", { name: short }), full: t("name.before", { name: full }) };
    }
    case "patch":
      return same(name.step === null ? t("name.patch") : t("name.patchNumber", { number: name.step }));
    case "stash":
      return same(t("name.stash"));
    case "localChanges":
      return same(t("name.localChanges"));
    case "current":
      return same(t("name.current"));
    case "other":
      return same(t("name.other"));
  }
}

export function sideText(t: TFunction<"conflicts">, side: DescribedSide): NamedSide {
  const branch = side.branch ?? t("name.detached");
  return { ...nameText(t, side.name), role: t(`role.${side.role}`, { branch }) };
}

export function useSideNames(info: OperationInfo): SideNames {
  const { t } = useTranslation("conflicts");
  return useMemo(() => ({ ours: sideText(t, info.ours), theirs: sideText(t, info.theirs) }), [t, info]);
}
