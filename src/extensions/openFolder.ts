import { addRepository, getRepositories, loadRegistry } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";

const comparable = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "");

/** The repository of the list that is in this folder. */
export const repositoryAt = (path: string): Repository | undefined =>
  getRepositories().find((repo) => comparable(repo.path) === comparable(path));

/** Opens the repository of a folder in a tab, and adds it to the list if it is not there yet. */
export async function openFolder(path: string): Promise<void> {
  const repoId = repositoryAt(path)?.id ?? (await addRepository(path));
  await loadRegistry();
  useWorkspace.getState().openTab(repoId);
}
