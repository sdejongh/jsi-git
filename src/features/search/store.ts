import { create } from "zustand";
import type { PatternSyntax } from "@/bindings/PatternSyntax";
import type { RepoPath } from "@/bindings/RepoPath";
import type { SearchQuery } from "@/bindings/SearchQuery";
import type { SearchResults } from "@/bindings/SearchResults";
import type { SearchScope } from "@/bindings/SearchScope";
import { isErrorKind } from "@/ipc/errorKind";
import { type GitError, normalizeError } from "@/ipc/errors";
import { cancelOperation } from "@/ipc/operation";
import { searchFiles } from "@/ipc/search";
import type { RepoId } from "@/ipc/types";

export const viewId = "search";
export const patternInputId = "search-pattern";

/** Matching lines read at first, and when more are asked for. */
export const limits = [2000, 20_000] as const;

export type Where = "worktree" | "untracked" | "ignored" | "index" | "revision";

export interface Form {
  tab: "files" | "history";
  pattern: string;
  where: Where;
  revision: string;
  syntax: PatternSyntax;
  ignoreCase: boolean;
  wholeWords: boolean;
  context: number;
  include: string;
  exclude: string;
  submodules: boolean;
}

export const emptyForm: Form = {
  tab: "files",
  pattern: "",
  where: "worktree",
  revision: "HEAD",
  syntax: "fixed",
  ignoreCase: false,
  wholeWords: false,
  context: 2,
  include: "",
  exclude: "",
  submodules: false,
};

const patterns = (text: string) =>
  text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

export const pathspecsOf = (form: Pick<Form, "include" | "exclude">) => [
  ...patterns(form.include),
  ...patterns(form.exclude).map((pattern) => `:(exclude)${pattern}`),
];

const scopeOf = ({ where, revision }: Form): SearchScope => {
  if (where === "untracked" || where === "ignored")
    return { type: "untracked", ignored: where === "ignored" };
  return where === "revision" ? { type: "revision", revision } : { type: where };
};

export function queryOf(form: Form, maxResults: number): SearchQuery {
  return {
    pattern: form.pattern,
    scope: scopeOf(form),
    syntax: form.syntax,
    ignoreCase: form.ignoreCase,
    wholeWords: form.wholeWords,
    context: form.context,
    pathspecs: pathspecsOf(form),
    // Git cannot look into submodules of an arbitrary set of untracked files.
    submodules: form.submodules && form.where !== "untracked" && form.where !== "ignored",
    maxResults,
  };
}

export interface Search {
  form: Form;
  /** The form of the results on screen: they stay as they are while the form is edited. */
  ran: Form | null;
  limit: number;
  opId: string | null;
  results: SearchResults | null;
  error: GitError | null;
  wasCancelled: boolean;
  closed: ReadonlySet<RepoPath>;
}

export const emptySearch: Search = {
  form: emptyForm,
  ran: null,
  limit: limits[0],
  opId: null,
  results: null,
  error: null,
  wasCancelled: false,
  closed: new Set(),
};

interface Store {
  repos: Record<RepoId, Search>;
  set: (repoId: RepoId, values: Partial<Search>) => void;
  edit: (repoId: RepoId, values: Partial<Form>) => void;
  run: (repoId: RepoId, limit?: number) => Promise<void>;
  cancel: (repoId: RepoId) => void;
}

/** Searches by repository: they stay when the user goes to a result and comes back. */
export const useSearchStore = create<Store>((set, get) => {
  const of = (repoId: RepoId) => get().repos[repoId] ?? emptySearch;
  const update = (repoId: RepoId, values: Partial<Search>) =>
    set(({ repos }) => ({ repos: { ...repos, [repoId]: { ...(repos[repoId] ?? emptySearch), ...values } } }));
  const stop = (repoId: RepoId) => {
    const { opId } = of(repoId);
    if (opId) void cancelOperation(opId).catch(() => {});
  };
  return {
    repos: {},
    set: update,
    edit: (repoId, values) => update(repoId, { form: { ...of(repoId).form, ...values } }),
    run: async (repoId, limit = limits[0]) => {
      const { form } = of(repoId);
      if (form.pattern === "") return;
      stop(repoId);
      const opId = crypto.randomUUID();
      update(repoId, {
        opId,
        ran: form,
        limit,
        error: null,
        wasCancelled: false,
        results: null,
        closed: new Set(),
      });
      try {
        const results = await searchFiles(repoId, queryOf(form, limit), opId);
        if (of(repoId).opId === opId) update(repoId, { opId: null, results });
      } catch (cause) {
        if (of(repoId).opId !== opId) return;
        const cancelled = isErrorKind(normalizeError(cause), "cancelled");
        update(repoId, {
          opId: null,
          error: cancelled ? null : normalizeError(cause),
          wasCancelled: cancelled,
        });
      }
    },
    cancel: (repoId) => {
      stop(repoId);
      update(repoId, { opId: null, wasCancelled: true });
    },
  };
});
