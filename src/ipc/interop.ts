import type { CvsImportOptions } from "@/bindings/CvsImportOptions";
import type { DaemonOptions } from "@/bindings/DaemonOptions";
import type { FastExportOptions } from "@/bindings/FastExportOptions";
import type { InstawebServer } from "@/bindings/InstawebServer";
import type { InteropComponents } from "@/bindings/InteropComponents";
import type { P4Action } from "@/bindings/P4Action";
import type { SvnAction } from "@/bindings/SvnAction";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** Which optional commands of git are installed. The programs they need are only found out when used. */
export const getComponents = (repoId: RepoId) => call<InteropComponents>("interop_components", { repoId });

/** Fails with `confirmationRequired` when the file exists, until `confirmed`. */
export const fastExport = (
  repoId: RepoId,
  file: string,
  options: FastExportOptions,
  confirmed: boolean,
  opId: string,
) => call<void>("interop_fast_export", { repoId, file, options, confirmed, opId });
/** Can be undone. With `force`, branches can go back. */
export const fastImport = (repoId: RepoId, file: string, force: boolean, opId: string) =>
  call<void>("interop_fast_import", { repoId, file, force, opId });

/** Returns what git prints. `dcommit` publishes: without `dryRun`, ask first. */
export const runSvn = (
  repoId: RepoId,
  action: Exclude<SvnAction, { type: "clone" }>,
  confirmed: boolean,
  opId: string,
) => call<string>("interop_svn", { repoId, action, confirmed, opId });
/** Returns what git prints. `submit` publishes: without `dryRun`, ask first. */
export const runP4 = (
  repoId: RepoId,
  action: Exclude<P4Action, { type: "clone" }>,
  confirmed: boolean,
  opId: string,
) => call<string>("interop_p4", { repoId, action, confirmed, opId });

/* These make a repository, and add it to the list. */
export const cloneSvn = (
  url: string,
  path: string,
  standardLayout: boolean,
  authorsFile: string | null,
  opId: string,
) => call<RepoId>("interop_svn_clone", { url, path, standardLayout, authorsFile, opId });
export const cloneP4 = (depot: string, path: string, opId: string) =>
  call<RepoId>("interop_p4_clone", { depot, path, opId });
export const importCvs = (options: CvsImportOptions, opId: string) =>
  call<RepoId>("interop_cvsimport", { options, opId });

/** Ends when the operation is cancelled. `daemon:ready` gives the address. */
export const serve = (repoId: RepoId, options: DaemonOptions, opId: string) =>
  call<void>("interop_daemon", { repoId, options, opId });
/** Returns the address. The server runs until `stopInstaweb`, even after the application is closed. */
export const startInstaweb = (repoId: RepoId, server: InstawebServer, port: number) =>
  call<string>("interop_instaweb_start", { repoId, server, port });
export const stopInstaweb = (repoId: RepoId) => call<void>("interop_instaweb_stop", { repoId });

export const useComponents = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["interop"], () => getComponents(repoId));
