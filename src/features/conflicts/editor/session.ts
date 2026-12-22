import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import {
  Compartment,
  type EditorState,
  type Extension,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { ConflictDetail } from "@/bindings/ConflictDetail";
import type { RegionChoice } from "@/bindings/RegionChoice";
import type { RepoPath } from "@/bindings/RepoPath";
import type { RepoId } from "@/ipc/types";
import {
  type Conflict,
  choiceText,
  type Pieces,
  rawConflicts,
  type SimpleChoice,
  type TextContent,
  toPieces,
} from "../model/regions";
import { publishDraft } from "../store";
import {
  choicesOf,
  chooseSpec,
  createResultState,
  planSave,
  type SavePlan,
  type Tracked,
  textsOf,
  trackedField,
} from "./tracking";

/** What the interface shows of a session. A new object after each change. */
export interface SessionView {
  tracked: readonly Tracked[];
  /** The conflict being looked at, from 0. */
  active: number;
  remaining: number;
  isEdited: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** The file changed on disk since it was read. */
  isOutdated: boolean;
  /** The previous result, when some of its edits could not be carried over to the new version. */
  previousText: string | null;
}

export type TextConflictDetail = ConflictDetail & { content: TextContent };

/**
 * The resolution of one text file, from its first choice until it is saved. It outlives the components, so
 * changing file, view or mode loses nothing.
 */
export class ConflictSession {
  readonly repoId: RepoId;
  readonly path: RepoPath;
  /** The step of the operation it belongs to. */
  readonly step: string;
  readonly detail: TextConflictDetail;
  readonly pieces: Pieces;
  /** Extensions that depend on the mode and language, set by the editor on screen. */
  readonly appearance = new Compartment();

  state: EditorState;
  view: EditorView | null = null;

  #raw: string[];
  #active = 0;
  #newer: TextConflictDetail | null = null;
  #previousText: string | null = null;
  /** Starts with the edits of another version of the file. */
  #isCarried = false;
  #snapshot: SessionView;
  #listeners = new Set<() => void>();

  constructor(repoId: RepoId, step: string, detail: TextConflictDetail, from?: ConflictSession) {
    this.repoId = repoId;
    this.path = detail.file.path;
    this.step = step;
    this.detail = detail;
    this.pieces = toPieces(detail.content.regions);
    this.#raw = rawConflicts(detail.content);
    const start = from ? carryOver(from, this.pieces) : null;
    this.state = this.#createState(
      start?.texts ?? this.pieces.texts,
      start?.choices ?? this.pieces.conflicts.map(() => ({ type: "unresolved" })),
    );
    if (from && start) {
      this.#isCarried = start.isEdited;
      this.#previousText = start.isComplete ? null : from.plan().text;
    }
    this.#active = Math.max(
      0,
      this.state.field(trackedField).findIndex((item) => item.type === "unresolved"),
    );
    this.#snapshot = this.#describe();
    this.#publish();
  }

  #createState(texts: readonly string[], choices: readonly RegionChoice[]): EditorState {
    let doc = texts[0] ?? "";
    const tracked = this.pieces.conflicts.map((_, i): Tracked => {
      const choice = choices[i] ?? { type: "unresolved" };
      const from = doc.length;
      // Set below, with the others.
      doc += texts[i + 1] ?? "";
      return { from, to: from, type: choice.type === "unresolved" ? "unresolved" : "neither" };
    });
    const empty = createResultState(doc, tracked, this.appearance.of([]));
    const picks = new Map(choices.entries());
    const { state } = empty.update(chooseSpec(empty, this.pieces, picks));
    // Starts with nothing to undo.
    return createResultState(state.sliceDoc(), state.field(trackedField), this.appearance.of([]));
  }

  /* ------------------------------------------------------------- changes */

  dispatch(spec: TransactionSpec): void {
    this.apply([this.state.update(spec)]);
  }

  /** Also called by the editor on screen for each of its transactions. */
  apply(transactions: readonly Transaction[]): void {
    const last = transactions.at(-1);
    if (!last) return;
    this.state = last.state;
    this.view?.update(transactions);
    const cursor = transactions.some((t) => t.isUserEvent("select") || t.isUserEvent("input"))
      ? this.#conflictAt(this.state.selection.main.head)
      : -1;
    if (cursor !== -1) this.#active = cursor;
    this.#changed();
  }

  #conflictAt(position: number): number {
    return this.state.field(trackedField).findIndex((item) => position >= item.from && position < item.to);
  }

  choose(choice: SimpleChoice, index = this.#active): void {
    if (choice === "base" && this.conflict(index)?.base === null) return;
    this.#active = index;
    this.dispatch(chooseSpec(this.state, this.pieces, new Map([[index, { type: choice }]])));
    this.reveal("nearest");
  }

  /** The same choice for every conflict of the file. */
  chooseAll(choice: SimpleChoice): void {
    const picks = this.pieces.conflicts.map((_, i): [number, RegionChoice] => [i, { type: choice }]);
    this.dispatch(chooseSpec(this.state, this.pieces, new Map(picks)));
  }

  /** Forgets the choice of one conflict. */
  reset(index = this.#active): void {
    this.dispatch(chooseSpec(this.state, this.pieces, new Map([[index, { type: "unresolved" }]])));
  }

  resetAll(): void {
    const picks = this.pieces.conflicts.map((_, i): [number, RegionChoice] => [i, { type: "unresolved" }]);
    this.dispatch(chooseSpec(this.state, this.pieces, new Map(picks)));
  }

  /** Puts the cursor in the conflict, with the lines of both sides to start from if nothing is chosen. */
  editByHand(index = this.#active): void {
    this.#active = index;
    if (this.state.field(trackedField)[index]?.type === "unresolved") {
      const conflict = this.conflict(index);
      const text = (conflict && choiceText(conflict, { type: "oursThenTheirs" })) ?? "";
      this.dispatch(chooseSpec(this.state, this.pieces, new Map([[index, { type: "custom", text }]])));
    }
    const item = this.state.field(trackedField)[index];
    if (item) this.dispatch({ selection: { anchor: item.from } });
    this.reveal();
    this.view?.focus();
  }

  undo(): boolean {
    return this.#travel(undo);
  }

  redo(): boolean {
    return this.#travel(redo);
  }

  #travel(command: typeof undo): boolean {
    const before = this.state.field(trackedField);
    const done = command({ state: this.state, dispatch: (transaction) => this.apply([transaction]) });
    if (!done) return false;
    // Shows what just changed.
    const changed = this.state
      .field(trackedField)
      .findIndex(
        (item, i) => item.type !== before[i]?.type || item.to - item.from !== before[i].to - before[i].from,
      );
    if (changed !== -1) this.goTo(changed);
    return true;
  }

  goTo(index: number): void {
    if (this.pieces.conflicts.length === 0) return;
    this.activate(index);
    this.reveal();
  }

  /** Without scrolling, for a conflict that is already on screen. */
  activate(index: number): void {
    this.#active = Math.min(this.pieces.conflicts.length - 1, Math.max(0, index));
    this.#changed();
  }

  /** Next or previous conflict, around the end of the file. */
  move(step: 1 | -1): void {
    const count = this.pieces.conflicts.length;
    if (count > 0) this.goTo((this.#active + step + count) % count);
  }

  /** The first conflict without a choice, after the current one if possible. */
  goToOpen(): void {
    const tracked = this.state.field(trackedField);
    const order = tracked.map((_, i) => (this.#active + i) % tracked.length);
    const open = order.find((i) => tracked[i]?.type === "unresolved");
    if (open !== undefined) this.goTo(open);
  }

  /**
   * Shows the current conflict in the editor. The scroll effect of CodeMirror would also scroll what is
   * around it, and in Guided push the two versions out of sight.
   */
  reveal(where: "context" | "nearest" = "context", isRetry = false): void {
    const { view } = this;
    if (!view) return;
    view.requestMeasure({
      key: "reveal",
      read: () => {
        const item = this.state.field(trackedField)[this.#active];
        if (!item) return null;
        const { top } = view.lineBlockAt(item.from);
        const { bottom } = view.lineBlockAt(Math.max(item.from, item.to - 1));
        const { scrollTop, clientHeight } = view.scrollDOM;
        if (where === "nearest" && top >= scrollTop) {
          if (bottom <= scrollTop + clientHeight) return null;
          return Math.min(top, bottom - clientHeight);
        }
        // Leaves some lines above it, to see where it is.
        return top - clientHeight / 4;
      },
      write: (scrollTop) => {
        if (scrollTop === null) return;
        view.scrollDOM.scrollTop = scrollTop;
        // Lines that were never on screen have an estimated height, so look again once they are.
        if (!isRetry) requestAnimationFrame(() => this.reveal(where, true));
      },
    });
  }

  setAppearance(extension: Extension): void {
    this.dispatch({ effects: this.appearance.reconfigure(extension) });
  }

  /* ------------------------------------------------------- reading it back */

  conflict(index = this.#active): Conflict | undefined {
    return this.pieces.conflicts[index];
  }

  plan(): SavePlan {
    return planSave(this.state, this.pieces, this.#raw);
  }

  get choices(): RegionChoice[] {
    return choicesOf(this.state);
  }

  /** Another version of the file was read. The choices stay until the user decides. */
  setNewer(detail: TextConflictDetail | null): void {
    if (this.#newer?.fingerprint === detail?.fingerprint) return;
    this.#newer = detail;
    this.#changed();
  }

  get newer(): TextConflictDetail | null {
    return this.#newer;
  }

  forgetPreviousText(): void {
    this.#previousText = null;
    this.#changed();
  }

  /* --------------------------------------------------------- subscription */

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  snapshot = (): SessionView => this.#snapshot;

  #describe(): SessionView {
    const tracked = this.state.field(trackedField);
    return {
      tracked,
      active: this.#active,
      remaining: tracked.filter((item) => item.type === "unresolved").length,
      isEdited: this.#isCarried || undoDepth(this.state) > 0,
      canUndo: undoDepth(this.state) > 0,
      canRedo: redoDepth(this.state) > 0,
      isOutdated: this.#newer !== null,
      previousText: this.#previousText,
    };
  }

  #publish() {
    const total = this.pieces.conflicts.length;
    const { remaining, isEdited } = this.#snapshot;
    publishDraft(this.repoId, this.path, isEdited ? { chosen: total - remaining, total } : null);
  }

  #changed() {
    this.#snapshot = this.#describe();
    this.#publish();
    for (const listener of this.#listeners) listener();
  }
}

/** Finds the choices and edits of a session in another version of the same file. */
function carryOver(from: ConflictSession, pieces: Pieces) {
  const choices = from.choices;
  const texts = textsOf(from.state);
  const used = new Set<number>();
  const usedTexts = new Set<number>();
  /** The same item in the old version, each one once and in order when there are several. */
  const find = <T>(items: readonly T[], taken: Set<number>, isSame: (item: T) => boolean) => {
    const index = items.findIndex((item, i) => !taken.has(i) && isSame(item));
    if (index !== -1) taken.add(index);
    return index;
  };
  const newChoices = pieces.conflicts.map((conflict): RegionChoice => {
    const index = find(
      from.pieces.conflicts,
      used,
      (old) => old.ours === conflict.ours && old.theirs === conflict.theirs,
    );
    const choice = choices[index];
    if (!choice || (choice.type === "base" && conflict.base === null)) return { type: "unresolved" };
    return choice;
  });
  const newTexts = pieces.texts.map((text) => {
    const index = find(from.pieces.texts, usedTexts, (old) => old === text);
    return texts[index] ?? text;
  });
  const lostChoice = choices.some((choice, i) => choice.type !== "unresolved" && !used.has(i));
  const lostText = texts.some((text, i) => text !== from.pieces.texts[i] && !usedTexts.has(i));
  return {
    choices: newChoices,
    texts: newTexts,
    isEdited:
      newChoices.some((choice) => choice.type !== "unresolved") ||
      newTexts.some((text, i) => text !== pieces.texts[i]),
    isComplete: !lostChoice && !lostText,
  };
}

/* ---------------------------------------------------------- open sessions */

const sessions = new Map<string, ConflictSession>();
const keyOf = (repoId: RepoId, path: RepoPath) => `${repoId}\n${path}`;

/**
 * The session of a file. If the file changed while the user had made no choice, the new version simply
 * replaces the old one. Otherwise the session is kept and marked as outdated.
 */
export function openSession(repoId: RepoId, step: string, detail: TextConflictDetail): ConflictSession {
  const key = keyOf(repoId, detail.file.path);
  const known = sessions.get(key);
  if (known && known.step === step) {
    if (known.detail.fingerprint === detail.fingerprint) {
      known.setNewer(null);
      return known;
    }
    if (known.snapshot().isEdited) {
      known.setNewer(detail);
      return known;
    }
  }
  const session = new ConflictSession(repoId, step, detail);
  sessions.set(key, session);
  return session;
}

/** Starts again from a newer version of the file, with the choices and edits that still apply. */
export function reloadSession(session: ConflictSession, detail: TextConflictDetail): ConflictSession {
  const next = new ConflictSession(session.repoId, session.step, detail, session);
  sessions.set(keyOf(session.repoId, session.path), next);
  return next;
}

/** Once saved, or to start again. */
export function closeSession(repoId: RepoId, path: RepoPath): void {
  sessions.delete(keyOf(repoId, path));
  publishDraft(repoId, path, null);
}
