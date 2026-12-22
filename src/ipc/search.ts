import type { SearchQuery } from "@/bindings/SearchQuery";
import type { SearchResults } from "@/bindings/SearchResults";
import { call } from "./client";
import type { RepoId } from "./types";

export const searchFiles = (repoId: RepoId, query: SearchQuery, opId: string) =>
  call<SearchResults>("search_grep", { repoId, query, opId });
