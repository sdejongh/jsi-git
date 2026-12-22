import { useQuery } from "@tanstack/react-query";
import { call } from "./client";
import { appKey } from "./queries";
import type { AppInfo, RepoId } from "./types";

export const getAppInfo = () => call<AppInfo>("app_info");
/** Opens the system folder picker. Null when the user cancels. */
export const pickDirectory = (title: string) => call<string | null>("app_pick_directory", { title });
export const openInFileManager = (repoId: RepoId) => call<void>("app_open_folder", { repoId });
export const openInTerminal = (repoId: RepoId) => call<void>("app_open_terminal", { repoId });

export const useAppInfo = () => useQuery({ queryKey: appKey("info"), queryFn: getAppInfo });
