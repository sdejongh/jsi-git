import { useTranslation } from "react-i18next";
import { reportError } from "@/extensions/actions";
import { normalizeError } from "@/ipc/errors";
import { useRepository } from "@/ipc/repo";
import { useOperations } from "@/stores/operations";
import { usePrompts } from "@/stores/prompts";
import { EditorDialog } from "./EditorDialog";
import { PromptDialog } from "./PromptDialog";

/** Shows the questions of git and ssh, one at a time. The operation that asked waits for the answer. */
export function PromptHost() {
  const question = usePrompts((state) => state.questions[0]);
  const remove = usePrompts((state) => state.remove);
  if (!question) return null;
  const settle = async (reply: Promise<void>) => {
    try {
      await reply;
    } catch (error) {
      // The operation ended in the meantime: there is nothing left to answer.
      if (normalizeError(error).kind !== "promptClosed") reportError(error);
    }
    remove(question.id);
  };
  // The key drops what was typed as soon as another question comes.
  return question.type === "prompt" ? (
    <PromptDialog key={question.id} request={question.request} settle={settle} />
  ) : (
    <EditorDialog key={question.id} request={question.request} settle={settle} />
  );
}

/** Why the question comes: the operation and the repository that need the answer. */
export function Origin({ opId, repoId }: { opId: string | null; repoId: string | null }) {
  const { t } = useTranslation("prompts");
  const title = useOperations((state) => state.operations.find((op) => op.opId === opId)?.title);
  const name = useRepository(repoId)?.name;
  if (!title && !name) return null;
  return (
    <p className="text-muted text-sm">
      {t("askedBy")} <span className="font-medium text-fg">{[title, name].filter(Boolean).join(" · ")}</span>
    </p>
  );
}
