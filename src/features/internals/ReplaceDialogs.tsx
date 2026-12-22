import { Plus, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Dialog, Field, IconButton, useDialogHandle } from "@/components";
import { RefPicker, toRevision, useRefs } from "@/components/refs";
import { reportError } from "@/extensions";
import { evaluateRevision } from "@/ipc/plumbing";
import { useReplacements } from "@/ipc/replace";
import type { RepoId } from "@/ipc/types";
import { graft, replaceObject } from "./actions";

/** Says when the object is replaced already, which must be asked for. */
function useReplaced(repoId: RepoId) {
  const { t } = useTranslation("internals");
  const { data = [] } = useReplacements(repoId);
  const [isTaken, setTaken] = useState(false);
  const [force, setForce] = useState(false);
  return {
    force,
    /** Whether the user has to agree first. */
    check: async (revision: string): Promise<boolean> => {
      const { oid } = await evaluateRevision(repoId, revision);
      const isKnown = data.some(({ original }) => original === oid);
      setTaken(isKnown);
      return isKnown && !force;
    },
    field: isTaken && <Checkbox checked={force} onCheckedChange={setForce} label={t("replace.force")} />,
  };
}

export function ReplaceDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("internals");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const [object, setObject] = useState("");
  const [replacement, setReplacement] = useState("");
  const replaced = useReplaced(repoId);
  const isReady = object.trim() !== "" && replacement.trim() !== "";
  const save = async () => {
    if (!isReady) return;
    const original = toRevision(refs, object);
    try {
      if (await replaced.check(original)) return;
    } catch (error) {
      return reportError(error, repoId);
    }
    if (await replaceObject(repoId, original, toRevision(refs, replacement), replaced.force)) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("replace.title")}
      description={t("replace.help")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isReady}>
            {t("replace.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("replace.original")} help={t("replace.anyObject")}>
          <RefPicker repoId={repoId} value={object} onChange={setObject} />
        </Field>
        <Field label={t("replace.new")} help={t("replace.sameKind")}>
          <RefPicker repoId={repoId} value={replacement} onChange={setReplacement} />
        </Field>
        {replaced.field}
      </div>
    </Dialog>
  );
}

/** Gives a commit other parents, for example to join two histories. */
export function GraftDialog({
  repoId,
  commit: initial = "",
  parents: initialParents = [""],
}: {
  repoId: RepoId;
  commit?: string;
  parents?: string[];
}) {
  const { t } = useTranslation("internals");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const [commit, setCommit] = useState(initial);
  const [parents, setParents] = useState(() => initialParents.map((value, id) => ({ id, value })));
  const replaced = useReplaced(repoId);
  const isReady = commit.trim() !== "";
  const save = async () => {
    if (!isReady) return;
    const target = toRevision(refs, commit);
    try {
      if (await replaced.check(target)) return;
    } catch (error) {
      return reportError(error, repoId);
    }
    const chosen = parents.map(({ value }) => value.trim()).filter(Boolean);
    const isDone = await graft(
      repoId,
      target,
      chosen.map((value) => toRevision(refs, value)),
      replaced.force,
    );
    if (isDone) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("graft.title")}
      description={t("graft.help")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isReady}>
            {t("graft.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("graft.commit")}>
          <RefPicker repoId={repoId} value={commit} onChange={setCommit} />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 font-medium">{t("graft.parents")}</legend>
          {parents.map(({ id, value }, i) => (
            <div key={id} className="flex items-center gap-2">
              <RefPicker
                className="min-w-0 flex-1"
                repoId={repoId}
                label={t("graft.parent", { number: i + 1 })}
                value={value}
                onChange={(next) =>
                  setParents(parents.map((item) => (item.id === id ? { id, value: next } : item)))
                }
              />
              <IconButton
                size="sm"
                icon={X}
                label={t("graft.remove", { number: i + 1 })}
                onClick={() => setParents(parents.filter((item) => item.id !== id))}
              />
            </div>
          ))}
          {parents.length === 0 && <p className="text-muted text-sm">{t("graft.none")}</p>}
          <Button
            size="sm"
            className="self-start"
            icon={Plus}
            onClick={() =>
              setParents([...parents, { id: Math.max(-1, ...parents.map(({ id }) => id)) + 1, value: "" }])
            }
          >
            {t("graft.add")}
          </Button>
        </fieldset>
        {replaced.field}
      </div>
    </Dialog>
  );
}
