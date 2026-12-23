import { useState } from "react";
import type { ForgeAccountInfo } from "@/bindings/ForgeAccountInfo";
import { reportError } from "@/extensions";
import { allowGit } from "./actions";

/** The server of an address, as git tells them apart. */
export function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Lets git sign in with an account, and says if that worked. */
export function useAllowGit() {
  const [busy, setBusy] = useState(false);
  const allow = async (account: ForgeAccountInfo): Promise<boolean> => {
    setBusy(true);
    try {
      await allowGit(account);
      return true;
    } catch (error) {
      reportError(error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { allow, busy };
}
