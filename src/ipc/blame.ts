import type { Blame } from "@/bindings/Blame";
import type { BlameOptions } from "@/bindings/BlameOptions";
import type { RepoPath } from "@/bindings/RepoPath";
import { call } from "./client";
import type { RepoId } from "./types";

export const getBlame = (repoId: RepoId, path: RepoPath, options: BlameOptions, opId: string) =>
  call<Blame>("blame_file", { repoId, path, options, opId });
