import { FolderPlus, GitBranch, PackageOpen, Tag } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { BundleInfo } from "@/bindings/BundleInfo";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  ErrorState,
  Explain,
  Field,
  Input,
  isAbsolutePath,
  PathInput,
  Sha,
} from "@/components";
import { nameProblem, suggestName, useRefs } from "@/components/refs";
import { verifyBundle } from "@/ipc/bundle";
import type { RepoId } from "@/ipc/types";
import { fetch, fetchCommand, openClone } from "./actions";
import { branchToCheckOut, type Incoming, incomingOf, refspecOf } from "./model";

type Result = { file: string } & ({ info: BundleInfo; error: null } | { info: null; error: unknown });

/** Says what a bundle holds, then brings it here or in a new folder. */
export function ReadTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("bundles");
  const [typed, setTyped] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const path = typed.trim();
  const ready = isAbsolutePath(path);
  const read = async (file: string) => {
    try {
      setResult({ file, info: await verifyBundle(repoId, file), error: null });
    } catch (error) {
      setResult({ file, info: null, error });
    }
  };
  return (
    <div className="p-pad">
      <div className="mx-auto flex max-w-[720px] flex-col gap-4 compact:gap-3">
        <Explain>{t("read.explain")}</Explain>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) void read(path);
          }}
        >
          <Field label={t("read.file")} required>
            <PathInput
              kind="file"
              title={t("read.choose")}
              value={typed}
              onChange={(value) => {
                setTyped(value);
                setResult(null);
              }}
            />
          </Field>
          <div>
            <Button
              type="submit"
              variant={result ? undefined : "primary"}
              icon={PackageOpen}
              disabled={!ready}
            >
              {t("read.submit")}
            </Button>
          </div>
        </form>
        {result?.error ? <ErrorState error={result.error} /> : null}
        {result?.info && <Content key={result.file} repoId={repoId} file={result.file} info={result.info} />}
      </div>
    </div>
  );
}

function Content({ repoId, file, info }: { repoId: RepoId; file: string; info: BundleInfo }) {
  const { t } = useTranslation("bundles");
  const refs = useRefs(repoId);
  const incoming = incomingOf(info.heads, refs);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const [force, setForce] = useState(false);
  const isComplete = info.prerequisites.length === 0;
  const nameOf = (item: Incoming) => names[item.source] ?? item.name;
  const isTaken = (item: Incoming) => {
    const fullName = refspecOf(item, nameOf(item), false).destination;
    return refs.some((ref) => ref.fullName === fullName && ref.oid !== item.oid);
  };
  const chosen = incoming.filter((item) => !item.isHere && !left.has(item.source));
  const isWrong = (item: Incoming) => nameProblem(nameOf(item), []) !== null;
  const replaces = chosen.some(isTaken);
  const refspecs = chosen.map((item) => refspecOf(item, nameOf(item), force && isTaken(item)));
  const ready = info.isUsable && chosen.length > 0 && !chosen.some(isWrong);
  return (
    <section className="flex flex-col gap-4 compact:gap-3">
      {info.isUsable ? (
        <Banner
          tone="success"
          className="rounded-control"
          title={t(isComplete ? "read.complete" : "read.usable")}
        >
          {isComplete ? undefined : t("read.usableHelp")}
        </Banner>
      ) : (
        <Banner tone="warning" className="rounded-control" title={t("read.unusable")}>
          {info.prerequisites.length > 0
            ? t("read.needs", { count: info.prerequisites.length })
            : info.problem}
        </Banner>
      )}
      <div className="-mb-2 flex justify-between px-3 text-muted text-sm">
        <span>{t("read.inBundle")}</span>
        <span className="w-60">{t("read.here")}</span>
      </div>
      <ul className="divide-y divide-line rounded-control border border-line">
        {incoming.map((item) => {
          const Icon = item.kind === "tag" ? Tag : GitBranch;
          const isChosen = chosen.includes(item);
          return (
            <li
              key={item.source}
              className="flex min-h-row flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5"
            >
              <Checkbox
                checked={isChosen}
                disabled={item.isHere || !info.isUsable}
                ariaLabel={item.label}
                onCheckedChange={(checked) => {
                  const next = new Set(left);
                  if (checked) next.delete(item.source);
                  else next.add(item.source);
                  setLeft(next);
                }}
              />
              <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
              <span className="min-w-32 flex-1 break-all">{item.label}</span>
              <Sha value={item.oid} className="text-xs" />
              {item.isHere ? (
                <span className="w-60 text-muted text-sm">{t("read.isHere")}</span>
              ) : (
                <span className="flex w-60 flex-col">
                  <Input
                    mono
                    aria-label={t("read.nameHere", { name: item.label })}
                    aria-invalid={isWrong(item) || undefined}
                    disabled={!isChosen}
                    value={nameOf(item)}
                    onChange={({ target }) =>
                      setNames({ ...names, [item.source]: suggestName(target.value) })
                    }
                  />
                  {isChosen && isTaken(item) && (
                    <span className="mt-0.5 text-modified text-sm">{t("read.taken")}</span>
                  )}
                </span>
              )}
            </li>
          );
        })}
        {incoming.length === 0 && <li className="px-3 py-2 text-muted">{t("read.empty")}</li>}
      </ul>
      {replaces && (
        <Checkbox
          checked={force}
          onCheckedChange={setForce}
          label={t("fetch.force")}
          help={t("fetch.forceHelp")}
        />
      )}
      {chosen.length > 0 && <CommandPreview command={fetchCommand(file, refspecs)} />}
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <Button
          variant="primary"
          icon={GitBranch}
          disabled={!ready}
          onClick={() => void fetch(repoId, file, refspecs)}
        >
          {t("fetch.submit")}
        </Button>
        <Button
          icon={FolderPlus}
          disabled={!isComplete}
          title={isComplete ? undefined : t("clone.partial")}
          onClick={() => void openClone(file, branchToCheckOut(info.heads))}
        >
          {t("clone.open")}
        </Button>
      </div>
    </section>
  );
}
