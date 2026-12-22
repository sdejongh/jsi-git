import { describe, expect, it } from "vitest";
import { asSeries, countMails, isMailbox, looksLikeAddress, splitAddresses } from "./patch";

const diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n";
const mail = `From ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nFrom: Zoé <zoe@example.org>\nDate: Mon\nSubject: [PATCH] x\n\n---\n${diff}`;

describe("recognising patches", () => {
  it("tells mails from bare differences", () => {
    expect(isMailbox(diff)).toBe(false);
    expect(isMailbox(mail)).toBe(true);
    expect(isMailbox(mail.split("\n").slice(1).join("\n"))).toBe(true);
    expect(isMailbox(`${diff}+From: someone\n`)).toBe(false);
  });

  it("counts the commits", () => {
    expect(countMails(diff)).toBe(0);
    expect(countMails(mail + mail)).toBe(2);
    expect(countMails(mail.split("\n").slice(1).join("\n"))).toBe(1);
  });
});

describe("addresses", () => {
  it("separates them, but not inside a quoted name", () => {
    expect(splitAddresses('a@example.org, "Mercier, Zoé" <zoe@example.org>;\n b@example.org,')).toEqual([
      "a@example.org",
      '"Mercier, Zoé" <zoe@example.org>',
      "b@example.org",
    ]);
    expect(splitAddresses("  ")).toEqual([]);
  });

  it("notices what cannot be one", () => {
    expect(looksLikeAddress("Zoé <zoe@example.org>")).toBe(true);
    expect(looksLikeAddress("zoe@example.org")).toBe(true);
    expect(looksLikeAddress("zoe")).toBe(false);
    expect(looksLikeAddress("a@example.org b@example.org")).toBe(false);
  });
});

describe("series", () => {
  const commit = (sha: string, ...parents: string[]) => ({ sha, subject: sha, parents });

  it("needs commits that follow each other, newest first", () => {
    expect(asSeries([commit("c", "b"), commit("b", "a")])).toEqual({ revision: "c", count: 2 });
    expect(asSeries([commit("a")])).toEqual({ revision: "a", count: 1 });
    expect(asSeries([commit("c", "b"), commit("a")])).toBeNull();
    expect(asSeries([commit("m", "a", "b")])).toBeNull();
    expect(asSeries([])).toBeNull();
  });
});
