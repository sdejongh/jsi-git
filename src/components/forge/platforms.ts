import i18n from "i18next";
import { useTranslation } from "react-i18next";
import type { PlatformKind } from "@/bindings/forge/PlatformKind";

export const platforms = ["github", "gitlab", "gitea", "forgejo"] as const satisfies PlatformKind[];

export const platformNames: Record<PlatformKind, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  gitea: "Gitea",
  forgejo: "Forgejo",
};

/** The server most people mean. Gitea has none. */
export const publicServers: Record<PlatformKind, string> = {
  github: "https://github.com",
  gitlab: "https://gitlab.com",
  gitea: "",
  forgejo: "https://codeberg.org",
};

/** What a platform calls a request to merge a branch, ready to be placed in a text. */
export interface Words {
  request: string;
  requests: string;
  Request: string;
  Requests: string;
  [name: string]: string;
}

export function wordsOf(platform: PlatformKind | undefined): Words {
  const kind = platform === "gitlab" ? "merge" : "pull";
  const word = (form: string) => i18n.t(`forge:words.${kind}.${form}`);
  return {
    request: word("one"),
    requests: word("many"),
    Request: word("One"),
    Requests: word("Many"),
  };
}

/** The same, in a component that follows the language. */
export function useWords(platform: PlatformKind | undefined): Words {
  useTranslation("forge");
  return wordsOf(platform);
}

/** `#12`, or `!12` for a merge request of GitLab. */
export const numberOf = (platform: PlatformKind, number: number): string =>
  `${platform === "gitlab" ? "!" : "#"}${number}`;

export const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** What people type, as an address: "git.example.org" becomes "https://git.example.org". */
export function toAddress(text: string): string {
  const address = text.trim().replace(/\/+$/, "");
  return address === "" || /^\w+:\/\//.test(address) ? address : `https://${address}`;
}

/** Whether a token would travel in clear on a network. */
export function isInsecure(address: string): boolean {
  if (!address.toLowerCase().startsWith("http://")) return false;
  const host = hostOf(address).replace(/:\d+$/, "");
  return host !== "localhost" && host !== "[::1]" && !/^127(\.\d+){3}$/.test(host);
}

/** The page of the platform that makes an access token, with what the application needs already chosen. */
export function tokenPage(platform: PlatformKind, webUrl: string): string {
  const pages: Record<PlatformKind, string> = {
    github: "/settings/tokens/new?description=JSI%20Git&scopes=repo,workflow,read:org",
    gitlab:
      "/-/user_settings/personal_access_tokens?name=JSI%20Git&scopes=api,read_repository,write_repository",
    gitea: "/user/settings/applications",
    forgejo: "/user/settings/applications",
  };
  return webUrl + pages[platform];
}

export const permissionsOf: Record<PlatformKind, string[]> = {
  github: ["repo", "workflow", "read:org"],
  gitlab: ["api", "read_repository", "write_repository"],
  gitea: ["write:repository", "write:issue", "write:organization", "write:user"],
  forgejo: ["write:repository", "write:issue", "write:organization", "write:user"],
};
