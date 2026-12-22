import { afterEach, describe, expect, it } from "vitest";
import { textContent } from "../mockData";
import { compose } from "../model/regions";
import { useDrafts } from "../store";
import { align } from "./panes";
import {
  type ConflictSession,
  closeSession,
  openSession,
  reloadSession,
  type TextConflictDetail,
} from "./session";
import { changedWords } from "./words";

const labels = { ours: "HEAD", theirs: "topic" };
type Parts = Parameters<typeof textContent>[0];
const parts: Parts = [
  "start\n",
  ["one ours\n", "one\n", "one theirs\n"],
  "middle\n",
  ["", "two\n", "two theirs\n"],
  "end\n",
];

const detail = (values: Parts = parts, fingerprint = "v1") =>
  ({
    file: { path: "a.txt" },
    content: textContent(values, labels),
    fingerprint,
  }) as TextConflictDetail;

const open = (values?: Parts, fingerprint?: string) =>
  openSession("repo", "step", detail(values, fingerprint));
const text = (session: ConflictSession) => session.state.sliceDoc();
const place = (session: ConflictSession, word: string) => text(session).indexOf(word);
const type = (session: ConflictSession, from: number, insert: string, to = from) =>
  session.dispatch({ changes: { from, to, insert }, userEvent: "input.type" });

afterEach(() => closeSession("repo", "a.txt"));

describe("choosing", () => {
  it("starts without any of the conflicting lines", () => {
    const session = open();
    expect(text(session)).toBe("start\nmiddle\nend\n");
    expect(session.snapshot()).toMatchObject({ remaining: 2, isEdited: false, canUndo: false });
  });

  it("sends the choices themselves when nothing was typed", () => {
    const session = open();
    session.choose("oursThenTheirs", 0);
    session.choose("theirs", 1);
    const plan = session.plan();
    expect(plan).toMatchObject({
      type: "regions",
      choices: [{ type: "oursThenTheirs" }, { type: "theirs" }],
      remaining: 0,
    });
    expect(plan.text).toBe(text(session));
    expect(plan.text).toBe(compose(session.pieces, session.choices));
  });

  it("changes its mind without leaving anything behind", () => {
    const session = open();
    for (const choice of ["ours", "theirs", "base", "neither", "theirsThenOurs", "ours"] as const) {
      session.choose(choice, 0);
    }
    expect(text(session)).toBe("start\none ours\nmiddle\nend\n");
    session.reset(0);
    expect(text(session)).toBe("start\nmiddle\nend\n");
  });

  it("applies one choice to every conflict", () => {
    const session = open();
    session.chooseAll("theirs");
    expect(text(session)).toBe("start\none theirs\nmiddle\ntwo theirs\nend\n");
    session.undo();
    expect(session.snapshot().remaining).toBe(2);
  });

  it("refuses the original lines when git does not know them", () => {
    const session = open([["a\n", null, "b\n"]]);
    session.choose("base", 0);
    expect(session.snapshot().remaining).toBe(1);
  });

  it("goes around the conflicts", () => {
    const session = open();
    session.move(1);
    expect(session.snapshot().active).toBe(1);
    session.move(1);
    expect(session.snapshot().active).toBe(0);
    session.choose("ours", 0);
    session.goToOpen();
    expect(session.snapshot().active).toBe(1);
  });
});

describe("typing", () => {
  it("turns a choice into the text of the user", () => {
    const session = open();
    session.choose("ours", 0);
    session.choose("neither", 1);
    type(session, place(session, "ours"), "my ");
    expect(session.plan()).toMatchObject({
      type: "regions",
      choices: [{ type: "custom", text: "one my ours\n" }, { type: "neither" }],
    });
  });

  it("does not settle a conflict because of the line below it", () => {
    const session = open();
    type(session, place(session, "middle"), "the ");
    expect(session.choices[0]).toEqual({ type: "unresolved" });
    expect(text(session)).toBe("start\nthe middle\nend\n");
    type(session, place(session, "end"), "pasted\n");
    expect(session.choices[1]).toEqual({ type: "custom", text: "pasted\n" });
  });

  it("sends the whole text when lines outside of the conflicts changed", () => {
    const session = open();
    session.chooseAll("ours");
    type(session, place(session, "middle"), "new ");
    const plan = session.plan();
    expect(plan.type).toBe("text");
    expect(plan.text).toBe("start\none ours\nnew middle\nend\n");
  });

  it("saves halfway with the other conflicts as git wrote them", () => {
    const session = open();
    session.choose("ours", 1);
    type(session, 0, "very ");
    expect(session.plan()).toMatchObject({ type: "text", remaining: 1 });
    expect(session.plan().text).toBe(
      "very start\n<<<<<<< HEAD\none ours\n=======\none theirs\n>>>>>>> topic\nmiddle\nend\n",
    );
  });

  it("undoes and redoes choices and typing in order", () => {
    const session = open();
    session.choose("ours", 0);
    type(session, place(session, "ours"), "my ");
    session.undo();
    expect(session.choices[0]).toEqual({ type: "ours" });
    session.undo();
    expect(session.choices[0]).toEqual({ type: "unresolved" });
    expect(session.undo()).toBe(false);
    session.redo();
    session.redo();
    expect(session.choices[0]).toEqual({ type: "custom", text: "one my ours\n" });
  });
});

describe("another version of the file", () => {
  it("replaces the first one while nothing was chosen", () => {
    open();
    const session = open([["x\n", "", "y\n"]], "v2");
    expect(session.detail.fingerprint).toBe("v2");
    expect(session.snapshot().isOutdated).toBe(false);
  });

  it("waits for the user otherwise, then keeps the choices that still apply", () => {
    const session = open();
    session.choose("theirs", 0);
    type(session, place(session, "end"), "the ");
    const changed: Parts = ["// added\n", "start\n", ...parts.slice(1)];
    expect(open(changed, "v2")).toBe(session);
    expect(session.snapshot().isOutdated).toBe(true);
    expect(session.detail.fingerprint).toBe("v1");

    const next = reloadSession(session, detail(changed, "v2"));
    expect(text(next)).toBe("// added\nstart\none theirs\nmiddle\nthe end\n");
    expect(next.snapshot()).toMatchObject({ remaining: 1, isEdited: true, previousText: null });
  });

  it("keeps the previous result when some of it no longer applies", () => {
    const session = open();
    session.chooseAll("theirs");
    const next = reloadSession(session, detail(["start\n", ["one else\n", "one\n", "one\n"], "end\n"], "v2"));
    expect(next.snapshot().previousText).toContain("one theirs");
    next.forgetPreviousText();
    expect(next.snapshot().previousText).toBeNull();
  });
});

it("tells the list how far the file is", () => {
  const session = open();
  expect(useDrafts.getState().drafts).toEqual({});
  session.choose("ours", 0);
  expect(Object.values(useDrafts.getState().drafts)).toEqual([{ chosen: 1, total: 2 }]);
});

it("makes every pane as tall as the tallest", () => {
  expect(
    align([
      { texts: [1, 2], conflicts: [0] },
      { texts: [1, 3], conflicts: [0] },
    ]),
  ).toEqual({ texts: [1, 3], conflicts: [1] });
});

it("marks the words that changed", () => {
  const after = "version 4.3.0";
  const words = changedWords("version 4.1.0", after).map(({ from, to }) => after.slice(from, to));
  expect(words.join("")).toContain("3");
  expect(words.join("")).not.toContain("version");
});
