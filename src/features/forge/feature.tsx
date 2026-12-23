import { ExternalLink, GitFork, KeyRound, Rocket, UserPlus } from "lucide-react";
import { lazy } from "react";
import { defineFeature } from "@/extensions";
import { useUi } from "@/stores/ui";
import { openAccount, openFork, openRepositoryPage, publish } from "./actions";

const showAccounts = () => useUi.getState().openSettings("forge");

/** Accounts on GitHub, GitLab, Gitea and Forgejo, and the repositories they give access to. */
export default defineFeature({
  id: "forge",
  settings: [
    {
      id: "forge",
      title: "forge:accounts.title",
      icon: KeyRound,
      order: 45,
      component: lazy(() => import("./AccountsPanel")),
    },
  ],
  commands: [
    {
      id: "forge.addAccount",
      scope: "app",
      title: "forge:account.add",
      keywords: ["github", "gitlab", "gitea", "forgejo", "token", "jeton", "login", "connexion"],
      icon: UserPlus,
      run: openAccount,
    },
    {
      id: "forge.publish",
      scope: "repo",
      title: "forge:publish.open",
      keywords: ["github", "gitlab", "create", "remote", "créer", "dépôt"],
      icon: Rocket,
      run: ({ repo }) => publish(repo),
    },
    {
      id: "forge.fork",
      scope: "repo",
      title: "forge:fork.open",
      keywords: ["github", "gitlab", "copy", "copie"],
      icon: GitFork,
      run: ({ repo }) => openFork(repo.id),
    },
    {
      id: "forge.browse",
      scope: "repo",
      title: "forge:browseRepository",
      keywords: ["github", "gitlab", "web"],
      icon: ExternalLink,
      run: ({ repo }) => openRepositoryPage(repo.id),
    },
  ],
  errorFixes: (["forgeNoToken", "forgeUnauthorized", "forgeForbidden"] as const).map((kind) => ({
    id: `forge.${kind}`,
    kind,
    title: "forge:accounts.open" as const,
    run: showAccounts,
  })),
  slots: {
    "prompt.signIn": [{ id: "forge.signIn", component: lazy(() => import("./SignInHint")) }],
    "remote.add": [{ id: "forge.publish", component: lazy(() => import("./PublishOffer")) }],
    "repository.clone": [{ id: "forge.browse", component: lazy(() => import("./CloneSource")) }],
  },
});
