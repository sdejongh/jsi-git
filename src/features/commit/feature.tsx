import {
  ArrowUpFromLine,
  FilePlus2,
  GitCommitHorizontal,
  History,
  PencilLine,
  Settings2,
  Wrench,
} from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button, openDialog } from "@/components";
import { defineFeature, navigate, onReverted, type RepoContext } from "@/extensions";
import { guard } from "@/extensions/actions";
import { useRepository } from "@/ipc/repo";
import { changesView, focusSummary, startAmend } from "./aim";
import { activeForms, CommitForm } from "./CommitForm";
import { CommitSettings } from "./CommitSettings";
import { CorrectCommitDialog, RecentMessagesDialog } from "./dialogs";
import { commitPreferences, giveBack, takeBack, updateDraft, useCommitSession } from "./store";

const showForm = ({ repo }: RepoContext) => {
  navigate(changesView, {}, repo.id);
  focusSummary();
};

/** Where there is nothing to commit, the last commit can still be improved. */
function ChangeLastCommit({ repoId }: { repoId: string }) {
  const { t } = useTranslation("commit");
  const headSha = useRepository(repoId)?.headSha;
  if (!headSha) return null;
  return (
    <Button icon={PencilLine} onClick={() => void guard(repoId, () => startAmend(repoId, headSha))}>
      {t("tool.amend")}
    </Button>
  );
}

/** The form follows Undo and Redo: a commit taken back returns its message. */
function FollowUndo() {
  useEffect(
    () =>
      onReverted(({ repoId, direction, operation, oid }) => {
        if (oid === null || !["commit", "amend"].includes(operation)) return;
        if (direction === "undo") giveBack(repoId, oid);
        else takeBack(repoId, oid);
      }),
    [],
  );
  return null;
}

/** Writing commits: the form under the list of changes, and everything a commit can have. */
export default defineFeature({
  id: "commit",
  background: [FollowUndo],
  slots: {
    "changes.footer": [{ id: "commit.form", component: CommitForm }],
    "changes.clean": [{ id: "commit.amend", component: ChangeLastCommit }],
  },
  commands: [
    {
      id: "commit.create",
      scope: "repo",
      view: changesView,
      title: "commit:command.create",
      icon: GitCommitHorizontal,
      shortcut: "mod+enter",
      when: ({ repo }) => activeForms.has(repo.id),
      run: ({ repo }) => activeForms.get(repo.id)?.send(),
    },
    {
      id: "commit.createOther",
      scope: "repo",
      view: changesView,
      title: "commit:command.createOther",
      keywords: ["push"],
      icon: ArrowUpFromLine,
      shortcut: "mod+shift+enter",
      when: ({ repo }) => activeForms.has(repo.id),
      run: ({ repo }) => activeForms.get(repo.id)?.send(!commitPreferences.get().pushes),
    },
    {
      id: "commit.write",
      scope: "repo",
      title: "commit:command.write",
      keywords: ["message"],
      icon: GitCommitHorizontal,
      shortcut: "mod+m",
      when: ({ repo }) => repo.changes > 0,
      run: showForm,
    },
    {
      id: "commit.amend",
      scope: "repo",
      title: "commit:tool.amend",
      keywords: ["amend"],
      icon: PencilLine,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => repo.headSha && startAmend(repo.id, repo.headSha),
    },
    {
      id: "commit.correct",
      scope: "repo",
      title: "commit:tool.correct",
      keywords: ["fixup", "squash", "reword", "autosquash"],
      icon: Wrench,
      when: ({ repo }) => repo.headSha !== null,
      run: ({ repo }) => openDialog(<CorrectCommitDialog repoId={repo.id} />),
    },
    {
      id: "commit.empty",
      scope: "repo",
      title: "commit:command.empty",
      keywords: ["allow-empty"],
      icon: FilePlus2,
      run: (ctx) => {
        updateDraft(ctx.repo.id, { allowEmpty: true });
        showForm(ctx);
      },
    },
    {
      id: "commit.recent",
      scope: "repo",
      view: changesView,
      title: "commit:tool.recent",
      icon: History,
      when: ({ repo }) => activeForms.has(repo.id),
      run: ({ repo }) => openDialog(<RecentMessagesDialog repoId={repo.id} />),
    },
    {
      id: "commit.options",
      scope: "repo",
      view: changesView,
      title: "commit:options.title",
      keywords: ["author", "date", "trailer", "gpg", "ssh", "sign"],
      icon: Settings2,
      when: ({ repo }) => activeForms.has(repo.id),
      run: () => useCommitSession.getState().setOptionsOpen(true),
    },
  ],
  menus: {
    commit: [
      {
        id: "commit.correct",
        group: "edit",
        title: "commit:tool.correctThis",
        icon: Wrench,
        when: ({ commits }) => commits.length === 1 && (commits[0]?.parents.length ?? 0) < 2,
        run: ({ repoId, commits }) => {
          const [commit] = commits;
          if (commit) {
            return openDialog(
              <CorrectCommitDialog repoId={repoId} commit={{ oid: commit.sha, subject: commit.subject }} />,
            );
          }
        },
      },
    ],
  },
  settings: [
    {
      id: "commit",
      title: "commit:settings.title",
      icon: GitCommitHorizontal,
      order: 30,
      component: CommitSettings,
    },
  ],
});
