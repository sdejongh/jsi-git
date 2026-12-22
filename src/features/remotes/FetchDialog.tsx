import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FetchOptions } from "@/bindings/FetchOptions";
import type { RecurseSubmodules } from "@/bindings/RecurseSubmodules";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Disclosure,
  Field,
  formatCommand,
  Input,
  Select,
  Textarea,
  useDialogHandle,
} from "@/components";
import { useRemotes } from "@/ipc/remote";
import type { RepoId } from "@/ipc/types";
import { fetchWith } from "./actions";
import { toLines } from "./model";
import { SubmodulesField } from "./SubmodulesField";

const every = "*";
type Tags = "usual" | "all" | "none";
type Depth = "usual" | "deepen" | "since" | "unshallow";

function command(options: FetchOptions): string {
  const { recurseSubmodules, tags } = options;
  return formatCommand(
    "fetch",
    !options.remote && "--all",
    options.prune && "--prune",
    options.pruneTags && "--prune-tags",
    tags !== undefined && (tags ? "--tags" : "--no-tags"),
    options.deepen !== undefined && `--deepen=${options.deepen}`,
    options.shallowSince && `--shallow-since=${options.shallowSince}`,
    options.unshallow && "--unshallow",
    options.force && "--force",
    options.atomic && "--atomic",
    recurseSubmodules &&
      `--recurse-submodules=${recurseSubmodules === "onDemand" ? "on-demand" : recurseSubmodules}`,
    options.remote,
    ...(options.refspecs ?? []),
  );
}

/** Downloads what is new on one or all remotes, without touching the files. */
export function FetchDialog({ repoId, remote: initial }: { repoId: RepoId; remote?: string }) {
  const { t } = useTranslation("remotes");
  const { open, close } = useDialogHandle();
  const remotes = useRemotes(repoId).data ?? [];
  const [remote, setRemote] = useState(initial ?? every);
  const [prune, setPrune] = useState(false);
  const [pruneTags, setPruneTags] = useState(false);
  const [tags, setTags] = useState<Tags>("usual");
  const [depth, setDepth] = useState<Depth>("usual");
  const [count, setCount] = useState("50");
  const [since, setSince] = useState("");
  const [force, setForce] = useState(false);
  const [refspecs, setRefspecs] = useState("");
  const [submodules, setSubmodules] = useState<RecurseSubmodules>();
  const only = remote === every ? undefined : remote;
  const specs = toLines(refspecs);
  const options: FetchOptions = {
    ...(only && { remote: only }),
    ...(only && specs.length > 0 && { refspecs: specs }),
    ...(prune && { prune }),
    ...(prune && pruneTags && { pruneTags }),
    ...(tags !== "usual" && { tags: tags === "all" }),
    ...(depth === "deepen" && { deepen: Math.max(1, Math.round(Number(count)) || 1) }),
    ...(depth === "since" && since !== "" && { shallowSince: since }),
    ...(depth === "unshallow" && { unshallow: true }),
    ...(force && { force }),
    ...(submodules && { recurseSubmodules: submodules }),
  };
  const submit = () => {
    close();
    void fetchWith(repoId, options, command(options));
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("fetch.title")}
      description={t("fetch.help")}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("fetch.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("fetch.from")}>
          <Select
            value={remote}
            onValueChange={setRemote}
            options={[
              { value: every, label: t("fetch.all") },
              ...remotes.map(({ name }) => ({ value: name, label: name })),
            ]}
          />
        </Field>
        <Checkbox
          checked={prune}
          onCheckedChange={setPrune}
          label={t("fetch.prune")}
          help={t("fetch.pruneHelp")}
        />
        <Field label={t("fetch.tags")}>
          <Select<Tags>
            value={tags}
            onValueChange={setTags}
            options={(["usual", "all", "none"] as const).map((value) => ({
              value,
              label: t(`fetch.tag.${value}`),
            }))}
          />
        </Field>
        <Disclosure defaultOpen={false}>
          <Checkbox
            checked={pruneTags}
            onCheckedChange={setPruneTags}
            disabled={!prune}
            label={t("fetch.pruneTags")}
            help={t("fetch.pruneTagsHelp")}
          />
          <Checkbox
            checked={force}
            onCheckedChange={setForce}
            label={t("fetch.force")}
            help={t("fetch.forceHelp")}
          />
          <Field label={t("fetch.depth")} help={t("fetch.depthHelp")}>
            <Select<Depth>
              value={depth}
              onValueChange={setDepth}
              options={(["usual", "deepen", "since", "unshallow"] as const).map((value) => ({
                value,
                label: t(`fetch.deep.${value}`),
              }))}
            />
          </Field>
          {depth === "deepen" && (
            <Field label={t("fetch.count")}>
              <Input type="number" min={1} value={count} onChange={({ target }) => setCount(target.value)} />
            </Field>
          )}
          {depth === "since" && (
            <Field label={t("fetch.since")}>
              <Input type="date" value={since} onChange={({ target }) => setSince(target.value)} />
            </Field>
          )}
          <SubmodulesField kind="fetch" value={submodules} onChange={setSubmodules} />
          {only && (
            <Field label={t("fetch.refspecs")} help={t("fetch.refspecsHelp")} optional>
              <Textarea mono rows={2} value={refspecs} onChange={({ target }) => setRefspecs(target.value)} />
            </Field>
          )}
        </Disclosure>
        <CommandPreview command={command(options)} />
      </div>
    </Dialog>
  );
}
