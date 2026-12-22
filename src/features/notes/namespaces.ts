import type { NotesNamespaces } from "@/bindings/NotesNamespaces";
import { nameProblem } from "@/components/refs";

const prefix = "refs/notes/";

/** Users never see the prefix, which all have. */
export const shortName = (namespace: string) =>
  namespace.startsWith(prefix) ? namespace.slice(prefix.length) : namespace;
export const fullName = (name: string) => (name.startsWith(prefix) ? name : prefix + name);

/** Those that exist, and the usual one even before its first note. */
export const choices = ({ refs, defaultRef }: NotesNamespaces) => [...new Set([defaultRef, ...refs])];

export const isName = (name: string) => name !== "" && nameProblem(name, []) === null;

/** A note of which both sides are still there, with the marks of git around them. */
export const isUnresolved = (content: string) => /^<{7} /m.test(content);
