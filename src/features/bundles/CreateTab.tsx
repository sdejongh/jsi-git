import { Cloud, GitBranch, PackagePlus, Tag } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { BundleContent } from "@/bindings/BundleContent";
import {
  Button,
  Checkbox,
  CommandPreview,
  Disclosure,
  EmptyState,
  Explain,
  Field,
  Input,
  isAbsolutePath,
  joinPath,
  PathInput,
  RadioList,
  SearchInput,
  VirtualList,
} from "@/components";
import { type PickableRef, RefPicker, toRevision, useRefs } from "@/components/refs";
import { useRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { create, createCommand } from "./actions";

const keyOf = (ref: PickableRef) => ref.fullName;
const icons = { local: GitBranch, remote: Cloud, tag: Tag };

export function CreateTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("bundles");
  const repo = useRepository(repoId);
  const refs = useRefs(repoId);
  const [typedFile, setFile] = useState("");
  const [what, setWhat] = useState<"all" | "chosen">("all");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [base, setBase] = useState("");
  const [since, setSince] = useState("");
  const file = typedFile.trim();
  if (!repo) return null;
  if (repo.headSha === null && refs.length === 0) {
    return (
      <EmptyState icon={PackagePlus} title={t("create.noCommit")} description={t("create.noCommitHelp")} />
    );
  }
  const picked = refs.filter((ref) => chosen.has(ref.fullName));
  const toggle = (items: readonly PickableRef[]) => {
    const next = new Set(chosen);
    const adds = items.some((ref) => !next.has(ref.fullName));
    for (const { fullName } of items) adds ? next.add(fullName) : next.delete(fullName);
    setChosen(next);
  };
  const content: BundleContent = {
    ...(what === "all"
      ? { all: true }
      : {
          // With HEAD, a clone of the file knows which branch to check out.
          include: [
            ...(picked.some(({ branch }) => branch?.current) ? ["HEAD"] : []),
            ...picked.map(({ fullName }) => fullName),
          ],
        }),
    ...(base.trim() !== "" && { exclude: [toRevision(refs, base)] }),
    ...(since !== "" && { since }),
  };
  const ready = isAbsolutePath(file) && (what === "all" || picked.length > 0);
  const wanted = search.trim().toLowerCase();
  return (
    <form
      className="p-pad"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void create(repoId, file, content);
      }}
    >
      <div className="mx-auto flex max-w-[720px] flex-col gap-4 compact:gap-3">
        <Explain>{t("create.explain")}</Explain>
        <Field label={t("create.what")}>
          <RadioList
            label={t("create.what")}
            value={what}
            onValueChange={setWhat}
            options={[
              { value: "all", label: t("create.all"), help: t("create.allHelp") },
              { value: "chosen", label: t("create.chosen"), help: t("create.chosenHelp") },
            ]}
          />
        </Field>
        {what === "chosen" && (
          <div className="flex h-56 flex-col overflow-hidden rounded-control border border-line">
            <div className="shrink-0 border-line border-b p-1.5">
              <SearchInput value={search} onValueChange={setSearch} label={t("create.search")} />
            </div>
            <VirtualList
              items={refs.filter(({ name }) => name.toLowerCase().includes(wanted))}
              getKey={keyOf}
              getText={({ name }) => name}
              getLabel={(ref) =>
                chosen.has(ref.fullName) ? t("create.isChosen", { name: ref.name }) : ref.name
              }
              label={t("create.chosen")}
              selectionMode="multiple"
              onSpace={toggle}
              onActivate={(ref) => toggle([ref])}
              rowHeight={32}
              empty={<EmptyState title={t("create.none")} />}
              renderRow={(ref) => {
                const Icon = icons[ref.kind];
                return (
                  <>
                    <span className="flex" onPointerDown={(event) => event.stopPropagation()}>
                      <Checkbox
                        tabIndex={-1}
                        checked={chosen.has(ref.fullName)}
                        onCheckedChange={() => toggle([ref])}
                        ariaLabel={ref.name}
                      />
                    </span>
                    <Icon className="ml-2.5 size-icon shrink-0 text-subtle" aria-hidden />
                    <span className="ml-2 min-w-0 flex-1 truncate">{ref.name}</span>
                  </>
                );
              }}
            />
          </div>
        )}
        <Field label={t("create.file")} help={t("create.fileHelp")} required>
          <PathInput
            kind="save"
            title={t("create.choose")}
            fileName={`${repo.name}.bundle`}
            placeholder={joinPath(repo.path, `../${repo.name}.bundle`)}
            value={typedFile}
            onChange={setFile}
          />
        </Field>
        <Disclosure title={t("create.partial")} defaultOpen={false}>
          <Explain>{t("create.partialHelp")}</Explain>
          <Field label={t("create.base")} help={t("create.baseHelp")} optional>
            <RefPicker repoId={repoId} value={base} onChange={setBase} />
          </Field>
          <Field label={t("create.since")} optional inline>
            <Input
              type="date"
              className="w-44"
              value={since}
              onChange={({ target }) => setSince(target.value)}
            />
          </Field>
        </Disclosure>
        <CommandPreview command={createCommand(file, content)} />
        <div className="pb-2">
          <Button type="submit" variant="primary" icon={PackagePlus} disabled={!ready}>
            {t("create.submit")}
          </Button>
        </div>
      </div>
    </form>
  );
}
