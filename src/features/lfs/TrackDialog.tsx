import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Explain,
  Field,
  formatCommand,
  Textarea,
  useDialogHandle,
} from "@/components";
import type { RepoId } from "@/ipc/types";
import { track } from "./actions";
import { readPatterns } from "./model";

const common = ["*.psd", "*.zip", "*.mp4", "*.pdf", "*.wav"];

/** Chooses which files Git LFS keeps from now on. */
export function TrackDialog({ repoId, initial }: { repoId: RepoId; initial: string }) {
  const { t } = useTranslation("lfs");
  const { open, close } = useDialogHandle();
  const [typed, setTyped] = useState(initial);
  const [lockable, setLockable] = useState(false);
  const patterns = readPatterns(typed);
  const ready = patterns.length > 0;
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("track.title")}
      onSubmit={() => {
        if (!ready) return;
        close();
        void track(repoId, patterns, lockable);
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("track.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Explain>{t("track.explain")}</Explain>
        <Field label={t("track.patterns")} help={t("track.patternsHelp")} required>
          <Textarea
            mono
            rows={3}
            value={typed}
            placeholder="*.psd"
            onChange={({ target }) => setTyped(target.value)}
          />
        </Field>
        <fieldset className="flex flex-wrap items-center gap-1.5">
          <legend className="sr-only">{t("track.common")}</legend>
          {common
            .filter((pattern) => !patterns.includes(pattern))
            .map((pattern) => (
              <Button key={pattern} size="sm" onClick={() => setTyped([...patterns, pattern].join("\n"))}>
                {pattern}
              </Button>
            ))}
        </fieldset>
        <Checkbox
          checked={lockable}
          onCheckedChange={setLockable}
          label={t("track.lockable")}
          help={t("track.lockableHelp")}
        />
        <CommandPreview
          command={formatCommand(
            "lfs",
            "track",
            lockable && "--lockable",
            "--",
            ...(patterns.length > 0 ? patterns : ["…"]),
          )}
        />
      </div>
    </Dialog>
  );
}
