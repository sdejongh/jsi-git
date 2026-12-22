import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ExpireOptions } from "@/bindings/ExpireOptions";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Field,
  formatCommand,
  Select,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { expireReflog } from "@/ipc/reflog";
import type { RepoId } from "@/ipc/types";

const ages = ["90", "30", "7", "0"] as const;
type Age = (typeof ages)[number];

/** Forgetting past positions cannot be undone: that is what they are for. */
export function ExpireDialog({ repoId, reference }: { repoId: RepoId; reference: string | null }) {
  const { t } = useTranslation("recovery");
  const { open, close } = useDialogHandle();
  const [age, setAge] = useState<Age>("90");
  const [isAll, setAll] = useState(false);
  const [isSure, setSure] = useState(false);
  const name = reference ?? "HEAD";
  const command = formatCommand(
    "reflog",
    "expire",
    `--expire=${age === "0" ? "all" : `${age}.days`}`,
    `--expire-unreachable=${age === "0" ? "all" : `${age}.days`}`,
    isAll ? "--all" : name,
  );
  const run = () => {
    if (!isSure) return;
    close();
    const expire: ExpireOptions["expire"] =
      age === "0" ? { type: "all" } : { type: "olderThanDays", days: Number(age) };
    void runOperation({
      repoId,
      title: t("expire.running"),
      command,
      run: (opId) =>
        expireReflog(
          repoId,
          { expire, expireUnreachable: expire, ...(isAll ? {} : { reference: name }) },
          true,
          opId,
        ),
      success: t("expire.done"),
      refresh: ["refs"],
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      role="alertdialog"
      title={t("expire.title")}
      onSubmit={run}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="danger" icon={Trash2} disabled={!isSure}>
            {t("expire.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Banner tone="danger" className="rounded-control" title={t("expire.warning")}>
          {t("expire.help")}
        </Banner>
        <Field label={t("expire.age")} inline>
          <Select<Age>
            className="w-64"
            value={age}
            onValueChange={setAge}
            options={ages.map((value) => ({
              value,
              label: value === "0" ? t("expire.all") : t("expire.olderThan", { count: Number(value) }),
            }))}
          />
        </Field>
        <Checkbox
          checked={isAll}
          onCheckedChange={setAll}
          label={t("expire.everywhere")}
          help={t("expire.everywhereHelp", { name: name.replace("refs/heads/", "") })}
        />
        <Checkbox checked={isSure} onCheckedChange={setSure} label={t("expire.acknowledge")} />
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
