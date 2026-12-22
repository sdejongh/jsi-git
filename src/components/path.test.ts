import { expect, it } from "vitest";
import { displayPath } from "./path";

it("replaces what cannot be displayed in a path, and nothing else", () => {
  expect(displayPath("dossier/été 1.txt")).toBe("dossier/été 1.txt");
  expect(displayPath("caf\0e9.txt")).toBe("caf\ufffd.txt");
  expect(displayPath("\0ff\0fea")).toBe("\ufffd\ufffda");
  expect(displayPath("two\nlines")).toBe("two␊lines");
  // Would show as "invoice_exe.pdf".
  expect(displayPath("invoice_\u202efdp.exe")).toBe("invoice_\ufffdfdp.exe");
});
