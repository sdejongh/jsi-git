import { useQuery } from "@tanstack/react-query";
import type { InstalledTools } from "@/bindings/InstalledTools";
import { call } from "./client";
import { appKey, queryClient } from "./queries";
import type { AppInfo, RepoId } from "./types";

export const getAppInfo = () => call<AppInfo>("app_info");
/** Opens the system folder picker. Null when the user cancels. */
export const pickDirectory = (title: string) => call<string | null>("app_pick_directory", { title });
/** Chooses a file that exists. Null when the user cancels. */
export const pickFile = (title: string) => call<string | null>("app_pick_file", { title });
/** Chooses where to save a file. The system asks before it replaces one. */
export const pickSaveFile = (title: string, defaultName: string) =>
  call<string | null>("app_pick_save_file", { title, defaultName });
export const openInFileManager = (repoId: RepoId) => call<void>("app_open_folder", { repoId });
/** Shows a file selected in the file manager. */
export const revealFile = (repoId: RepoId, path: string) => call<void>("app_reveal_file", { repoId, path });
export const openInTerminal = (repoId: RepoId) => call<void>("app_open_terminal", { repoId });
/** Opens the folder of the repository, or one of its files. */
export const openInEditor = (repoId: RepoId, path: string | null = null) =>
  call<void>("app_open_editor", { repoId, path });
/** The programs found on this computer. The first one of a kind is used when nothing is chosen. */
export const useInstalledTools = () =>
  useQuery({
    queryKey: appKey("installedTools"),
    queryFn: () => call<InstalledTools>("app_installed_tools"),
    // The user may have just installed one.
    staleTime: 0,
  });
/** Opens a web page in the browser. */
export const openUrl = (url: string) => call<void>("app_open_url", { url });

const infoKey = appKey("info");
export const useAppInfo = () => useQuery({ queryKey: infoKey, queryFn: getAppInfo });
export const loadAppInfo = () => queryClient.fetchQuery({ queryKey: infoKey, queryFn: getAppInfo });

/** Looks for git again, after it was installed or chosen in the settings. */
export async function detectGit(): Promise<AppInfo> {
  const info = await call<AppInfo>("app_detect_git");
  queryClient.setQueryData(infoKey, info);
  // What failed without git can be read now.
  if (info.git.type === "found")
    await queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== "app" });
  return info;
}
