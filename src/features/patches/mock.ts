import type { AmOptions } from "@/bindings/AmOptions";
import type { AmOutcome } from "@/bindings/AmOutcome";
import type { ApplyOptions } from "@/bindings/ApplyOptions";
import type { ApplyOutcome } from "@/bindings/ApplyOutcome";
import type { EmailPreview } from "@/bindings/EmailPreview";
import type { EmailRequest } from "@/bindings/EmailRequest";
import type { FileChange } from "@/bindings/FileChange";
import type { PatchCheck } from "@/bindings/PatchCheck";
import type { PatchSelection } from "@/bindings/PatchSelection";
import type { PatchSource } from "@/bindings/PatchSource";
import type { QuiltImportOptions } from "@/bindings/QuiltImportOptions";
import { asOperation, logCommand, type MockHandlers, mockError, pause, playProgress } from "@/ipc/mock";
import type { RepoId } from "@/ipc/types";
import {
  ancestors,
  headOid,
  moveBranch,
  openRepo,
  resolve,
  settle,
  takeRestorePoint,
  writeCommit,
} from "@/sequencer/mock";
import { isMailbox } from "./patch";

type Repo = { repoId: RepoId };
type Patch = Repo & { source: PatchSource; options?: ApplyOptions };

const textOf = (source: PatchSource) => (source.type === "text" ? source.content : "");

/** A patch with the word CONFLICT in it does not apply, to see how that looks. */
function check(source: PatchSource, options: ApplyOptions = {}): PatchCheck {
  const text = textOf(source);
  const files = text.split(/^diff --git /m).slice(1);
  if (files.length === 0) throw mockError("patchFailed", "error: No valid patches in input");
  const applies = !text.includes("CONFLICT") || (options.reverse ?? false);
  return {
    files: files.map((part) => ({
      path: /^a\/(.+?) b\//.exec(part)?.[1] ?? "?",
      added: part.includes("Binary files") ? null : (part.match(/^\+(?!\+\+)/gm)?.length ?? 0),
      removed: part.includes("Binary files") ? null : (part.match(/^-(?!--)/gm)?.length ?? 0),
    })),
    applies,
    problem: applies
      ? null
      : "error: patch failed: src/config.rs:12\nerror: src/config.rs: patch does not apply",
  };
}

const slug = (subject: string) =>
  subject
    .replace(/[^\w.]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 52);

function selected(repoId: RepoId, selection: PatchSelection) {
  const repo = openRepo(repoId);
  const tip = selection.type === "range" ? selection.range.to : selection.revision;
  const excluded =
    selection.type === "range"
      ? ancestors(repo, [resolve(repo, selection.range.from).oid])
      : new Set<string>();
  const own = ancestors(repo, [resolve(repo, tip).oid]);
  const commits = repo.commits.filter(
    ({ oid, parents }) => own.has(oid) && !excluded.has(oid) && parents.length < 2,
  );
  return (selection.type === "last" ? commits.slice(0, selection.count) : commits).reverse();
}

const requireConfirmation = (confirmed: boolean | undefined, what: string) => {
  if (!confirmed) throw mockError("confirmationRequired", `${what} cannot be undone`);
};
const confirmationOf = (request: EmailRequest) => JSON.stringify(request);

export const mockHandlers: MockHandlers = {
  patch_format: asOperation(
    "patch_format",
    async ({
      repoId,
      selection,
      directory,
    }: Repo & { selection: PatchSelection; directory: string }): Promise<string[]> => {
      await pause(300);
      logCommand(repoId, ["format-patch", `--output-directory=${directory}`], { durationMs: 80 });
      return selected(repoId, selection).map(
        ({ subject }, i) => `${directory}/${String(i + 1).padStart(4, "0")}-${slug(subject)}.patch`,
      );
    },
  ),
  patch_check: async ({ source, options }: Patch) => {
    await pause(80);
    return check(source, options);
  },
  patch_apply: asOperation(
    "patch_apply",
    async ({ repoId, source, options = {} }: Patch): Promise<ApplyOutcome> => {
      await pause(200);
      const { files, applies, problem } = check(source, options);
      if (!applies && !options.reject) throw mockError("patchFailed", problem ?? "");
      const repo = openRepo(repoId);
      takeRestorePoint(repoId, "patchApply");
      logCommand(repoId, ["apply"], { durationMs: 20 });
      const isStaged = options.target === "index" || options.target === "both";
      const own = new Set(files.map(({ path }) => path));
      repo.files = [
        ...repo.files.filter(({ path }) => !own.has(path)),
        ...files.map(({ path }) => ({
          path,
          originalPath: null,
          kind: "tracked" as const,
          staged: isStaged ? ("modified" as const) : null,
          unstaged: isStaged ? null : ("modified" as const),
          conflict: null,
          submodule: null,
        })),
      ];
      settle(repoId);
      return applies ? "applied" : "rejected";
    },
  ),
  am_apply: asOperation(
    "am_apply",
    async ({ repoId, source }: Repo & { source: PatchSource; options?: AmOptions }): Promise<AmOutcome> => {
      await pause(400);
      const text = textOf(source);
      if (!isMailbox(text)) throw mockError("patchFailed", "Patch format detection failed.");
      const { applies, problem } = check(source);
      if (!applies) throw mockError("patchFailed", problem ?? "");
      const repo = openRepo(repoId);
      takeRestorePoint(repoId, "am", repo.summary.branch.name);
      logCommand(repoId, ["am"], { durationMs: 95 });
      let head = headOid(repo);
      for (const mail of text.split(/^(?=From [0-9a-f]{40,64} )/m).filter((part) => part.trim() !== "")) {
        const subject = /^Subject: (?:\[.*?\] ?)?(.+)$/m.exec(mail)?.[1] ?? "patch";
        const files = check({ type: "text", content: mail }).files.map(
          ({ path, added, removed }): FileChange => ({
            path,
            originalPath: null,
            change: "modified",
            oldMode: "100644",
            newMode: "100644",
            oldOid: null,
            newOid: null,
            additions: added,
            deletions: removed,
            isSubmodule: false,
          }),
        );
        head = writeCommit(repo, { parents: [head], message: subject, files }).oid;
      }
      moveBranch(repo, repo.summary.branch.name, head);
      settle(repoId);
      return { type: "completed" };
    },
  ),
  patch_request_pull: asOperation(
    "patch_request_pull",
    async ({
      repoId,
      start,
      url,
      end,
      opId,
    }: Repo & { start: string; url: string; end: string | null; opId: string }) => {
      await playProgress(opId, repoId, ["Contacting the server"], 700);
      const commits = selected(repoId, {
        type: "range",
        range: { from: start, to: end ?? "HEAD", symmetric: false },
      });
      const base = commits[0]?.parents[0] ?? start;
      return {
        text: `The following changes since commit ${base}:\n\nare available in the Git repository at:\n\n  ${url} ${end}\n\n----------------------------------------------------------------\nRobin Mercier (${commits.length}):\n${commits.map(({ subject }) => `      ${subject}`).join("\n")}\n`,
        warning: commits.length > 0 ? null : "No commit to pull.",
      };
    },
  ),
  patch_email_preview: asOperation(
    "patch_email_preview",
    async ({ request }: Repo & { request: EmailRequest }): Promise<EmailPreview> => {
      await pause(400);
      const recipients = [...(request.to ?? []), ...(request.cc ?? []), ...(request.bcc ?? [])].map(
        (address) => /<(.+)>/.exec(address)?.[1] ?? address,
      );
      return {
        transcript: (request.patches ?? [])
          .map(
            (path) =>
              `Dry-OK. Log says:\nServer: smtp.example.org\nMAIL FROM:<robin@example.org>\n${recipients.map((address) => `RCPT TO:<${address}>`).join("\n")}\n${path}\n`,
          )
          .join("\n"),
        recipients: [...new Set(recipients)].sort(),
        confirmation: confirmationOf(request),
      };
    },
  ),
  patch_email_send: asOperation(
    "patch_email_send",
    async ({
      request,
      confirmation,
      confirmed,
    }: Repo & { request: EmailRequest; confirmation: string; confirmed?: boolean }) => {
      requireConfirmation(confirmed, "sending mail");
      if (confirmation !== confirmationOf(request)) {
        throw mockError("staleDiff", "the mail changed since it was previewed; nothing was sent");
      }
      await pause(900);
      return "OK. Log says:\nResult: 250\n";
    },
  ),
  patch_imap_send: asOperation("patch_imap_send", async ({ confirmed }: { confirmed?: boolean }) => {
    requireConfirmation(confirmed, "uploading mail");
    await pause(700);
  }),
  patch_quiltimport: asOperation(
    "patch_quiltimport",
    async ({ options }: Repo & { options: QuiltImportOptions }) => {
      await pause(400);
      return options.dryRun ? "0001-fix-build.patch\n0002-add-manual.patch\n" : "";
    },
  ),
};
