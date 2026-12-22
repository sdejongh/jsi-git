import type { CommitTarget } from "@/extensions";

/** Mails of `format-patch` make commits, with their author and message. A bare patch only changes files. */
export const isMailbox = (text: string): boolean =>
  /^From [0-9a-f]{40,64} /m.test(text) || (/^From: .+/m.test(text) && /^Subject: /m.test(text));

/** How many commits a mailbox makes. */
export const countMails = (text: string): number =>
  text.match(/^From [0-9a-f]{40,64} /gm)?.length ?? (isMailbox(text) ? 1 : 0);

/** Addresses separated by commas, semicolons or line breaks, but not those inside a quoted name. */
export const splitAddresses = (text: string): string[] =>
  (text.match(/(?:"[^"]*"|[^,;\n"])+/g) ?? []).map((address) => address.trim()).filter(Boolean);

export const looksLikeAddress = (address: string): boolean => /^(?:.*<)?[^\s<>@]+@[^\s<>@]+>?$/.test(address);

/** The newest and the number of commits that directly follow each other. Null when they do not. */
export function asSeries(commits: readonly CommitTarget[]): { revision: string; count: number } | null {
  const [newest] = commits;
  if (!newest || commits.some(({ parents }) => parents.length > 1)) return null;
  const isChain = commits.every(({ parents }, i) => {
    const next = commits[i + 1];
    return !next || parents[0] === next.sha;
  });
  return isChain ? { revision: newest.sha, count: commits.length } : null;
}
