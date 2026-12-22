import { useTranslation } from "react-i18next";
import { Dialog } from "@/components/Dialog";
import { Kbd } from "@/components/Kbd";
import { getRegistry } from "@/extensions/registry";
import type { I18nKey } from "@/i18n";
import { useUi } from "@/stores/ui";
import { allViews } from "../nav/views";

interface Entry {
  id: string;
  binding: string;
  title: I18nKey;
}

const listKeys: Entry[] = [
  { id: "move", binding: "arrowdown", title: "shell:shortcuts.move" },
  { id: "extend", binding: "shift+arrowdown", title: "shell:shortcuts.extend" },
  { id: "all", binding: "mod+a", title: "shell:shortcuts.all" },
  { id: "menu", binding: "shift+f10", title: "shell:shortcuts.menu" },
];

/** Every shortcut, read from the registry so that the list cannot drift from the application. */
export function ShortcutList() {
  const { t } = useTranslation("shell");
  const { commands, shortcutNotes } = getRegistry();
  const bound = commands.flatMap(({ id, shortcut, title, scope }) =>
    shortcut ? [{ id, binding: shortcut, title, scope }] : [],
  );
  const sections: { title: string; entries: Entry[] }[] = [
    { title: t("shortcuts.general"), entries: bound.filter((entry) => entry.scope === "app") },
    { title: t("shortcuts.repository"), entries: bound.filter((entry) => entry.scope === "repo") },
    {
      title: t("shortcuts.views"),
      entries: allViews().flatMap(({ id, shortcut, title }) =>
        shortcut ? [{ id, binding: shortcut, title }] : [],
      ),
    },
    { title: t("shortcuts.lists"), entries: [...listKeys, ...shortcutNotes] },
  ];
  return (
    <div className="columns-2 gap-10 max-[760px]:columns-1">
      {sections
        .filter((section) => section.entries.length > 0)
        .map((section) => (
          <section key={section.title} className="mb-6 break-inside-avoid">
            <h3 className="mb-1 font-semibold">{section.title}</h3>
            <dl>
              {section.entries.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center gap-4 border-line border-b py-1.5 last:border-0"
                >
                  <dt className="min-w-0 flex-1 text-muted">{t(entry.title)}</dt>
                  <dd>
                    <Kbd binding={entry.binding} className="text-xs" />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
    </div>
  );
}

export function CheatSheet() {
  const { t } = useTranslation("shell");
  const open = useUi((state) => state.cheatSheetOpen);
  const set = useUi((state) => state.set);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => set({ cheatSheetOpen: next })}
      size="lg"
      title={t("shortcuts.title")}
      description={t("shortcuts.description")}
    >
      <ShortcutList />
    </Dialog>
  );
}
