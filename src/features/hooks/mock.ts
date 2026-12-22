import type { Hook } from "@/bindings/Hook";
import type { HookRun } from "@/bindings/HookRun";
import type { Hooks } from "@/bindings/Hooks";
import type { RunHookOptions } from "@/bindings/RunHookOptions";
import { changed, emitMock, logCommand, type MockHandlers, mockError, mockRepo, pause } from "@/ipc/mock";
import { settingValue } from "@/ipc/mock/config";
import type { RepoId } from "@/ipc/types";

type Target = { repoId: RepoId; name: string };

const names = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "post-index-change",
];
const samples = new Set([
  "applypatch-msg",
  "commit-msg",
  "fsmonitor-watchman",
  "post-update",
  "pre-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "pre-push",
  "pre-rebase",
  "pre-receive",
  "prepare-commit-msg",
  "push-to-checkout",
  "sendemail-validate",
  "update",
]);
const sampleOf = (name: string) => `#!/bin/sh
#
# An example hook script for ${name}.
# Called by git with the arguments of the hook. It should exit with a
# non-zero status after issuing an appropriate message to stop.

if ! git diff --cached --check; then
\techo "Error: remove the spaces at the end of the lines." >&2
\texit 1
fi
`;

interface File {
  content: string;
  isActive: boolean;
}
const files = new WeakMap<ReturnType<typeof mockRepo>, Map<string, File>>();
/** harbor-api checks the types before a push. */
function filesOf(repoId: RepoId): Map<string, File> {
  const repo = mockRepo(repoId);
  const known =
    files.get(repo) ??
    new Map<string, File>(
      repo.repo.name === "harbor-api"
        ? [["pre-push", { content: "#!/bin/sh\nnpm run typecheck\n", isActive: true }]]
        : [],
    );
  files.set(repo, known);
  return known;
}
function find({ repoId, name }: Target): File {
  const file = filesOf(repoId).get(name);
  if (!file) throw mockError("pathNotFound", `there is no hook '${name}'`);
  return file;
}

export const mockHandlers: MockHandlers = {
  hooks_list: ({ repoId }: { repoId: RepoId }): Hooks => {
    const { path } = mockRepo(repoId).repo;
    const configuredPath = settingValue(repoId, "core.hookspath")?.value ?? null;
    const directory = configuredPath?.startsWith("/")
      ? configuredPath
      : `${path}/${configuredPath ?? ".git/hooks"}`;
    const known = filesOf(repoId);
    return {
      directory,
      configuredPath,
      hooks: names.map((name): Hook => {
        const file = known.get(name);
        const hasSample = samples.has(name);
        return {
          name,
          state: file ? (file.isActive ? "active" : "disabled") : hasSample ? "sample" : "missing",
          hasSample,
          isSymlink: false,
          path: `${directory}/${name}`,
        };
      }),
    };
  },
  hooks_read: ({ repoId, name }: Target) => {
    const file = filesOf(repoId).get(name);
    if (!file && !samples.has(name)) throw mockError("pathNotFound", `there is no hook '${name}'`);
    return file?.content ?? sampleOf(name);
  },
  hooks_write: ({
    repoId,
    name,
    content,
    enable,
    confirmed,
  }: Target & { content: string; enable: boolean; confirmed?: boolean }) => {
    if (!confirmed) throw mockError("confirmationRequired", "replacing a hook cannot be undone");
    const known = filesOf(repoId);
    known.set(name, { content, isActive: enable || (known.get(name)?.isActive ?? false) });
    changed(repoId, "config");
  },
  hooks_enable: (target: Target) => {
    find(target).isActive = true;
    changed(target.repoId, "config");
  },
  hooks_disable: (target: Target) => {
    find(target).isActive = false;
    changed(target.repoId, "config");
  },
  hooks_create_from_sample: ({ repoId, name }: Target) => {
    if (filesOf(repoId).has(name)) throw mockError("alreadyExists", `the hook '${name}' already exists`);
    filesOf(repoId).set(name, { content: sampleOf(name), isActive: true });
    changed(repoId, "config");
  },
  hooks_delete: ({ confirmed, ...target }: Target & { confirmed?: boolean }) => {
    if (!confirmed) throw mockError("confirmationRequired", "deleting a hook cannot be undone");
    find(target);
    filesOf(target.repoId).delete(target.name);
    changed(target.repoId, "config");
  },
  hooks_run: async ({
    options,
    opId,
    ...target
  }: Target & { options: RunHookOptions; opId: string }): Promise<HookRun> => {
    if (!find(target).isActive) throw mockError("pathNotFound", `cannot find a hook named ${target.name}`);
    const lines = ["> harbor-api@2.4.0 typecheck", "> tsc --noEmit", "", "No error found."];
    for (const text of lines) {
      emitMock("console:output", { opId, stream: "stdout", text: `${text}\n` });
      await pause(250);
    }
    logCommand(target.repoId, ["hook", "run", target.name, ...(options.args ?? [])], { durationMs: 1040 });
    return { exitCode: 0, output: `${lines.join("\n")}\n` };
  },
};
