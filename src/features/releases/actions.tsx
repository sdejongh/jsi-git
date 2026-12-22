import { openDialog } from "@/components";
import type { RepoId } from "@/ipc/types";
import { CreateReleaseDialog } from "./CreateReleaseDialog";

export const openCreate = (repoId: RepoId, tag?: string) =>
  openDialog<string>(<CreateReleaseDialog repoId={repoId} tag={tag} />);
