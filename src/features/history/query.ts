/** From what the filter bar holds to the query of the backend. */
import type { ContentFilter } from "@/bindings/ContentFilter";
import type { LogFilter } from "@/bindings/LogFilter";
import type { LogQuery } from "@/bindings/LogQuery";

export interface Filters {
  /** Searched in commit messages. */
  text: string;
  author: string;
  /** Days, `YYYY-MM-DD`, both included. */
  since: string;
  until: string;
  path: string;
  /** `-S` or `-G`. */
  contentMode: ContentFilter["type"];
  content: string;
  /** Full ref names. Everything when empty. */
  branches: string[];
  firstParent: boolean;
  noMerges: boolean;
}

export const noFilters: Filters = {
  text: "",
  author: "",
  since: "",
  until: "",
  path: "",
  contentMode: "occurrences",
  content: "",
  branches: [],
  firstParent: false,
  noMerges: false,
};

export type FilterKey =
  "text" | "author" | "since" | "until" | "path" | "content" | "branches" | "firstParent" | "noMerges";

export interface ActiveFilter {
  key: FilterKey;
  /** Empty for a switch. */
  value: string;
  /** What removing it changes. */
  reset: Partial<Filters>;
}

const shortRef = (name: string) => name.replace(/^refs\/(heads|remotes|tags)\//, "");

/** The filters in force, one chip each. */
export function activeFilters(filters: Filters): ActiveFilter[] {
  const active: ActiveFilter[] = [];
  for (const key of ["text", "author", "since", "until", "path", "content"] as const) {
    const value = filters[key].trim();
    if (value) active.push({ key, value, reset: { [key]: "" } });
  }
  if (filters.branches.length > 0) {
    active.push({
      key: "branches",
      value: filters.branches.map(shortRef).join(", "),
      reset: { branches: [] },
    });
  }
  if (filters.firstParent) active.push({ key: "firstParent", value: "", reset: { firstParent: false } });
  if (filters.noMerges) active.push({ key: "noMerges", value: "", reset: { noMerges: false } });
  return active;
}

/** Seconds since the epoch of a day typed in local time. */
function seconds(day: string, end: boolean): number | undefined {
  const time = Date.parse(`${day}T${end ? "23:59:59" : "00:00:00"}`);
  return Number.isNaN(time) ? undefined : Math.floor(time / 1000);
}

export function toQuery(filters: Filters): LogQuery {
  const filter: LogFilter = {};
  const text = filters.text.trim();
  const author = filters.author.trim();
  const path = filters.path.trim().replace(/\/+$/, "");
  if (text) filter.message = text;
  if (author) filter.author = author;
  if (filters.since) filter.since = seconds(filters.since, false);
  if (filters.until) filter.until = seconds(filters.until, true);
  if (path) filter.paths = [path];
  // Spaces can be what is searched for.
  if (filters.content) filter.content = { type: filters.contentMode, text: filters.content };
  if (filters.firstParent) filter.firstParent = true;
  if (filters.noMerges) filter.merges = false;
  return {
    scope:
      filters.branches.length > 0
        ? { type: "revisions", include: filters.branches, exclude: [] }
        : { type: "all" },
    order: "topological",
    filter,
  };
}

/** `LogFilter::keeps_graph` of git-core: without every parent listed there is nothing to draw. */
export function keepsGraph(filter: LogFilter): boolean {
  return Object.entries(filter).every(
    ([key, value]) =>
      value === undefined || key === "firstParent" || key === "regex" || key === "caseSensitive",
  );
}
