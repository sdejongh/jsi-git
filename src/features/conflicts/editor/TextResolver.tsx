import { Check, Redo2, RefreshCw, RotateCcw, Save, Undo2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  Banner,
  Button,
  Dialog,
  IconButton,
  type MenuEntry,
  openDialog,
  useDialogHandle,
} from "@/components";
import CodeView from "@/components/CodeView";
import { useSettings } from "@/stores/settings";
import { FileHeader } from "../FileHeader";
import type { FileResolverProps } from "../FileResolver";
import { displayPath } from "../model/paths";
import { otherSide, sides } from "../model/sides";
import { setActiveEditor } from "../store";
import { saveSession } from "./finish";
import { GuidedLayout } from "./GuidedLayout";
import { PanesLayout } from "./PanesLayout";
import { type ConflictSession, openSession, reloadSession, type TextConflictDetail } from "./session";

/** Resolves a text file conflict by conflict, in the layout of the current mode. */
export default function TextResolver(props: FileResolverProps & { detail: TextConflictDetail }) {
  const { repoId, file, names, info, step, detail } = props;
  const { t } = useTranslation("conflicts");
  const mode = useSettings((state) => state.mode);
  const [session, setSession] = useState(() => openSession(repoId, step, detail));
  useEffect(() => setSession(openSession(repoId, step, detail)), [repoId, step, detail]);
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot);
  const { remaining, canUndo, canRedo, tracked } = snapshot;

  useEffect(
    () =>
      setActiveEditor({
        repoId,
        choose: (choice) => session.choose(choice),
        move: (by) => session.move(by),
        // With nothing left to take back, the key must not reach further and undo an operation of git.
        undo: () => session.undo() || session.snapshot().canRedo,
        redo: () => session.redo() || session.snapshot().canUndo,
        finish: () => finish(session),
        hasBase: () => session.conflict()?.base != null,
      }),
    [repoId, session],
  );

  const values = { ours: names.ours.short, theirs: names.theirs.short };
  const entries: MenuEntry[] = [
    { type: "label", id: "each", label: t("each.title") },
    ...sides.map(
      (side): MenuEntry => ({
        id: `each-${side}`,
        label: t("each.keep", { name: names[side].short, other: names[otherSide(side)].short }),
        onSelect: () => session.chooseAll(side),
      }),
    ),
    { id: "each-both", label: t("each.both", values), onSelect: () => session.chooseAll("oursThenTheirs") },
    {
      id: "each-reset",
      label: t("each.reset"),
      icon: RotateCcw,
      disabled: remaining === tracked.length,
      onSelect: () => session.resetAll(),
    },
    {
      id: "save",
      label: t("save.partly"),
      icon: Save,
      disabled: !snapshot.isEdited || remaining === 0,
      onSelect: () => void saveSession(session),
    },
    { type: "separator", id: "before-whole" },
  ];

  const layout = { session, snapshot, names, info };
  return (
    <>
      <FileHeader
        repoId={repoId}
        file={file}
        names={names}
        isText
        entries={entries}
        actions={
          <>
            <IconButton
              icon={Undo2}
              size="sm"
              label={t("undo")}
              shortcut="mod+z"
              disabled={!canUndo}
              onClick={() => session.undo()}
            />
            <IconButton
              icon={Redo2}
              size="sm"
              label={t("redo")}
              shortcut="mod+shift+z"
              disabled={!canRedo}
              onClick={() => session.redo()}
            />
            <Button
              size="sm"
              icon={remaining === 0 ? Check : undefined}
              variant={remaining === 0 ? "primary" : "secondary"}
              className="mx-1"
              title={remaining === 0 ? undefined : t("finish.remaining", { count: remaining })}
              onClick={() => finish(session)}
            >
              {remaining === 0 ? t("finish.action") : t("finish.left", { count: remaining })}
            </Button>
          </>
        }
      />
      <Outdated session={session} onReload={setSession} />
      {snapshot.previousText !== null && <PreviousResult session={session} text={snapshot.previousText} />}
      {detail.content.encoding === "latin1" && (
        <Banner className="border-line border-b" title={t("encoding.notice")}>
          {t("encoding.help")}
        </Banner>
      )}
      {mode === "guided" ? <GuidedLayout {...layout} /> : <PanesLayout {...layout} mode={mode} />}
    </>
  );
}

/** Saves, or shows what is still missing. */
function finish(session: ConflictSession): void {
  if (session.snapshot().remaining === 0) void saveSession(session);
  else session.goToOpen();
}

/** The file changed on disk while the user was working on it. */
function Outdated({
  session,
  onReload,
}: {
  session: ConflictSession;
  onReload: (session: ConflictSession) => void;
}) {
  const { t } = useTranslation("conflicts");
  const { newer } = session;
  if (!newer) return null;
  return (
    <Banner
      tone="warning"
      icon={RefreshCw}
      className="border-line border-b"
      title={t("outdated.title")}
      actions={
        <Button size="sm" variant="primary" onClick={() => onReload(reloadSession(session, newer))}>
          {t("outdated.reload")}
        </Button>
      }
    >
      {t("outdated.help")}
    </Banner>
  );
}

function PreviousResult({ session, text }: { session: ConflictSession; text: string }) {
  const { t } = useTranslation("conflicts");
  return (
    <Banner
      className="border-line border-b"
      title={t("previous.title")}
      onDismiss={() => session.forgetPreviousText()}
      actions={
        <Button size="sm" onClick={() => void openDialog(<PreviousDialog text={text} path={session.path} />)}>
          {t("previous.show")}
        </Button>
      }
    >
      {t("previous.help")}
    </Banner>
  );
}

function PreviousDialog({ text, path }: { text: string; path: string }) {
  const { t } = useTranslation("conflicts");
  const { open, close } = useDialogHandle();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="lg"
      title={t("previous.title")}
      description={t("previous.help")}
      footer={
        <>
          <Button onClick={() => close()}>{t("previous.close")}</Button>
          <Button variant="primary" onClick={() => void navigator.clipboard.writeText(text)}>
            {t("previous.copy")}
          </Button>
        </>
      }
    >
      <div className="h-80 overflow-hidden rounded-control border border-line select-text">
        <CodeView value={text} label={displayPath(path)} />
      </div>
    </Dialog>
  );
}
