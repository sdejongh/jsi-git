import { describe, expect, it } from "vitest";
import { activeOptions, makePlan, type Situation, toFixupKind, toOptions } from "./plan";
import { type Draft, emptyDraft } from "./store";

const situation: Situation = {
  mode: "compact",
  staged: 2,
  others: 3,
  conflicts: 0,
  operation: null,
  isSeries: false,
  hasHead: true,
  hasIdentity: true,
  whenNothingStaged: "wait",
};
const written: Draft = { ...emptyDraft, summary: "Summary" };
const kept = { summary: "", description: "" };
const amending: Draft = { ...written, aim: { type: "amend", oid: "abc", original: kept, kept } };
const older = (how: "fixup" | "squash" | "rewrite", values: Partial<Draft> = {}): Draft => ({
  ...emptyDraft,
  aim: { type: "older", oid: "abc", subject: "Old", how, kept },
  ...values,
});
const plan = (draft: Draft, values: Partial<Situation> = {}) => makePlan(draft, { ...situation, ...values });
const options = (draft: Draft, values: Partial<Situation> = {}) =>
  toOptions(draft, plan(draft, values), { signoff: false, template: null });

describe("what the button does", () => {
  it("commits what is staged", () => {
    expect(plan(written)).toMatchObject({ action: "commit", obstacle: null, count: 2, stagesAll: false });
    expect(plan(emptyDraft).obstacle).toBe("summary");
  });

  it("offers everything when nothing is staged, always in Guided and by choice elsewhere", () => {
    const all = { action: "commitAll", obstacle: null, count: 3, stagesAll: true };
    expect(plan(written, { staged: 0, mode: "guided" })).toMatchObject(all);
    expect(plan(written, { staged: 0, whenNothingStaged: "commitAll" })).toMatchObject(all);
    expect(plan(written, { staged: 0 })).toMatchObject({ action: "wait", obstacle: "nothing" });
    expect(plan(written, { staged: 0, others: 0, mode: "guided" }).obstacle).toBe("nothing");
  });

  it("tells whether amending adds files, and does not need any", () => {
    expect(plan(amending)).toMatchObject({ action: "amend", obstacle: null });
    expect(plan(amending, { staged: 0 })).toMatchObject({ action: "amendMessage", stagesAll: false });
    expect(plan(amending, { staged: 0, others: 0 }).obstacle).toBeNull();
  });

  it("needs no summary for a correction, and takes everything if nothing is staged", () => {
    expect(plan(older("fixup"))).toMatchObject({ action: "correct", obstacle: null, stagesAll: false });
    expect(plan(older("squash"), { staged: 0 })).toMatchObject({ obstacle: null, stagesAll: true, count: 3 });
    expect(plan(older("fixup"), { staged: 0, others: 0 }).obstacle).toBe("nothing");
    expect(plan(older("rewrite")).obstacle).toBe("summary");
    expect(plan(older("rewrite", { summary: "Better" }), { staged: 0, others: 0 }).obstacle).toBeNull();
  });

  it("ends a merge, even one that changes nothing, once conflicts are resolved", () => {
    const merge = { operation: "merge", staged: 0, others: 0 };
    expect(plan(written, merge)).toMatchObject({ action: "finish", obstacle: null });
    expect(options(written, merge).allowEmpty).toBe(true);
    expect(plan(written, { ...merge, conflicts: 1 }).obstacle).toBe("conflicts");
  });

  it("stays aside of a rebase and never takes everything during it", () => {
    const rebase = { operation: "rebase", staged: 0, mode: "guided" } as const;
    expect(plan(written, rebase)).toMatchObject({ action: "wait", isAside: true });
    expect(plan(written, { operation: "cherryPick", isSeries: true }).isAside).toBe(true);
    expect(plan(written, { operation: "bisect" }).isAside).toBe(false);
  });

  it("asks who commits before asking for a summary", () => {
    expect(plan(emptyDraft, { hasIdentity: false }).obstacle).toBe("identity");
    expect(plan(written, { hasIdentity: null }).obstacle).toBeNull();
  });

  it("does not take an untouched template for a message", () => {
    const template = { summary: "[TICKET]", description: "Why:" };
    const draft: Draft = { ...emptyDraft, ...template, proposed: { ...template, from: "template" } };
    expect(plan(draft).obstacle).toBe("summary");
    expect(plan({ ...draft, summary: "[TICKET] Done" }).obstacle).toBeNull();
    expect(plan({ ...draft, proposed: { ...template, from: "prepared" } }).obstacle).toBeNull();
  });
});

describe("what git is asked", () => {
  it("leaves out what is not changed", () => {
    expect(options({ ...written, description: "Body\n" })).toEqual({ message: "Summary\n\nBody" });
  });

  it("sends every option", () => {
    const person = { name: "Zoé", email: "zoe@example.org" };
    const draft: Draft = {
      ...written,
      coAuthors: [person],
      author: person,
      signoff: true,
      signing: { type: "never" },
      trailers: [
        { key: "Fixes", value: "#12" },
        { key: "not valid", value: "x" },
        { key: "Empty", value: " " },
      ],
      allowEmpty: true,
      noVerify: true,
      authorDate: "2026-02-03T14:05",
    };
    expect(options(draft)).toMatchObject({
      coAuthors: [person],
      author: person,
      signoff: true,
      signing: { type: "never" },
      trailers: [{ key: "Fixes", value: "#12" }],
      allowEmpty: true,
      noVerify: true,
      authorDate: { time: new Date(2026, 1, 3, 14, 5).getTime() / 1000 },
    });
    expect(activeOptions(draft, false)).toEqual(
      expect.arrayContaining(["signoff", "unsigned", "author", "date", "trailers", "empty", "noVerify"]),
    );
  });

  it("amends, and takes the authorship only on request", () => {
    expect(options(amending)).toEqual({ message: "Summary", amend: true });
    expect(options({ ...amending, resetAuthor: true, author: { name: "a", email: "b@c" } })).toEqual({
      message: "Summary",
      amend: true,
      resetAuthor: true,
    });
    expect(options({ ...written, resetAuthor: true }).resetAuthor).toBeUndefined();
  });

  it("removes comments only when they come from a template", () => {
    const template = { text: "# Help", commentPrefix: "#" };
    const proposed = { summary: "", description: "# Help", from: "template" } as const;
    const draft: Draft = { ...written, description: "# Help", proposed };
    const read = (value: Draft) => toOptions(value, { action: "commit" }, { signoff: false, template });
    expect(read(draft).cleanup).toBe("comments");
    expect(read({ ...draft, proposed: null }).cleanup).toBeUndefined();
  });

  it("chooses the kind of correction", () => {
    expect(toFixupKind(older("fixup"), { count: 1 })).toEqual({ type: "fixup" });
    expect(toFixupKind(older("rewrite", { summary: "New" }), { count: 0 })).toEqual({
      type: "reword",
      message: "New",
    });
    expect(toFixupKind(older("rewrite", { summary: "New" }), { count: 2 }).type).toBe("amend");
  });
});
