import type { PushedRef } from "@/bindings/PushedRef";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushRef } from "@/bindings/PushRef";
import type { PushResult } from "@/bindings/PushResult";
import { formatCommand } from "@/components/CommandPreview";
import { GitError } from "@/ipc/errors";
import type { ErrorKind } from "@/ipc/types";

const refusals: Partial<Record<PushedRef["status"], ErrorKind>> = {
  nonFastForward: "nonFastForward",
  leaseRejected: "leaseRejected",
  alreadyExists: "alreadyExists",
  remoteRejected: "remoteRejected",
  rejected: "remoteRejected",
};

/** Gives the result of a push, or throws what the server refused as an error like the others. */
export function accepted(result: PushResult): PushResult {
  if (result.success) return result;
  const { refs, messages } = result;
  const kinds = refs.map(({ status }) => refusals[status]).filter((kind) => kind !== undefined);
  const lines = refs
    .filter(({ status }) => refusals[status])
    .map((ref) => `${ref.destination}: ${ref.summary}`);
  throw new GitError({
    kind: kinds[0] ?? "remoteRejected",
    message: lines.join("\n"),
    stderr: [messages.trim(), ...lines].filter(Boolean).join("\n"),
  });
}

const short = (ref: string) => ref.replace(/^refs\/heads\//, "");
const refspec = ({ source, destination }: PushRef) => {
  if (source === null) return `:${short(destination)}`;
  return short(source) === short(destination) ? short(source) : `${short(source)}:${short(destination)}`;
};

/** The command of a push, as someone would type it. */
export function pushCommand(remote: string, refs: readonly PushRef[], options: PushOptions = {}): string {
  const leases = refs.flatMap(({ destination, force }) =>
    force?.type === "withLease"
      ? [`--force-with-lease=${short(destination)}:${force.expected.slice(0, 8)}`]
      : [],
  );
  const { tags, recurseSubmodules } = options;
  return formatCommand(
    "push",
    options.dryRun && "--dry-run",
    options.setUpstream && "--set-upstream",
    options.atomic && "--atomic",
    options.noVerify && "--no-verify",
    options.allBranches && "--all",
    tags === "all" && "--tags",
    tags === "follow" && "--follow-tags",
    tags === "none" && "--no-follow-tags",
    recurseSubmodules &&
      `--recurse-submodules=${recurseSubmodules === "onDemand" ? "on-demand" : recurseSubmodules}`,
    ...(options.pushOptions ?? []).map((option) => `--push-option=${option}`),
    ...leases,
    refs.some(({ force }) => force?.type === "yes") && "--force",
    remote,
    ...refs.map(refspec),
  );
}
