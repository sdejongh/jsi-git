import { useRepoQuery } from "@/ipc/queries";
import { getRepositoryDetails } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";

export const useRepoDetails = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["details"], () => getRepositoryDetails(repoId));
