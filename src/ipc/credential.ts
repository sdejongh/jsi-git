import { useQuery } from "@tanstack/react-query";
import type { StoredCredential } from "@/bindings/StoredCredential";
import { call } from "./client";
import { appKey } from "./queries";
import type { AppError } from "./types";

/** Why the keyring of the system cannot be used, or null. */
export const getKeyringProblem = () => call<AppError | null>("credential_status");
/** What the application remembers: names only, never the secrets. */
export const listCredentials = () => call<StoredCredential[]>("credential_list");
export const forgetCredential = (credential: StoredCredential) =>
  call<void>("credential_forget", { credential });

export const useKeyringProblem = (enabled = true): AppError | null =>
  useQuery({ queryKey: appKey("keyring"), queryFn: getKeyringProblem, enabled }).data ?? null;
export const useCredentials = () =>
  useQuery({ queryKey: appKey("credentials"), queryFn: listCredentials, staleTime: 0 });
