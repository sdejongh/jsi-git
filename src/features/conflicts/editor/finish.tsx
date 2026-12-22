import i18n from "i18next";
import { openDialog, toast } from "@/components";
import { runOperation, undoOperation } from "@/extensions";
import { isErrorKind, readConflict, resolveRegions, resolveWithText } from "@/ipc/conflict";
import { invalidateRepo } from "@/ipc/queries";
import { refresh, selectFile } from "../actions";
import { MarkersDialog } from "../MarkersDialog";
import { fileName } from "../model/paths";
import { findMarkers, isThreeWay, unsupportedCharacter } from "../model/regions";
import { type ConflictSession, closeSession, type TextConflictDetail } from "./session";

/**
 * Writes the result of a session. With conflicts left, the choices already made are written and the others
 * stay in the file, so nothing is lost by stopping halfway.
 */
export async function saveSession(session: ConflictSession): Promise<void> {
  const { repoId, path, detail } = session;
  const plan = session.plan();
  const name = fileName(path);

  const character = unsupportedCharacter(plan.text, detail.content.encoding);
  if (character !== null) {
    toast({
      tone: "danger",
      title: i18n.t("conflicts:encoding.title", { character }),
      description: i18n.t("conflicts:encoding.help"),
    });
    return;
  }
  const isResolved = plan.remaining === 0;
  const markers = isResolved ? findMarkers(plan.text) : [];
  if (markers.length > 0) {
    const accepted = await openDialog<boolean>(<MarkersDialog name={name} lines={markers} />);
    if (!accepted) {
      const line = session.state.doc.line(Math.min(session.state.doc.lines, markers[0] ?? 1));
      session.view?.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
      session.view?.focus();
      return;
    }
  }

  const result = await runOperation({
    repoId,
    title: i18n.t("conflicts:run.save", { name }),
    run: async (opId) => {
      try {
        if (plan.type === "regions") {
          await resolveRegions(repoId, path, detail.fingerprint, plan.choices, opId);
        } else {
          await resolveWithText(repoId, path, detail.fingerprint, plan.text, isResolved, opId);
        }
        // Before the views refresh, or the choices would look like those of another version.
        closeSession(repoId, path);
        return "done" as const;
      } catch (error) {
        if (isErrorKind(error, "staleDiff")) return "stale" as const;
        throw error;
      }
    },
    refresh,
  });
  if (result === "stale") await showNewer(session);
  if (result !== "done") return;
  toast({
    tone: "success",
    title: successText(name, plan.remaining),
    onUndo: () => void undoOperation(repoId),
  });
  if (isResolved) selectFile(repoId, null);
}

const successText = (name: string, remaining: number) =>
  remaining === 0
    ? i18n.t("conflicts:done.resolved", { count: 1, name })
    : i18n.t("conflicts:done.saved", { count: remaining, name });

/** Reads the file again and tells the session, which then offers to reload. */
async function showNewer(session: ConflictSession): Promise<void> {
  try {
    const detail = await readConflict(session.repoId, session.path);
    if (isThreeWay(detail.content)) session.setNewer(detail as TextConflictDetail);
  } catch {
    // It is no longer in conflict: the list says so once refreshed.
  }
  invalidateRepo(session.repoId, refresh);
}
