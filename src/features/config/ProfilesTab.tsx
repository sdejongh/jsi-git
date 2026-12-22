import { Check, Pencil, Plus, Trash2, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { IdentityProfile } from "@/bindings/IdentityProfile";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  Explain,
  IconButton,
  openDialog,
  SkeletonRows,
} from "@/components";
import { useIdentity } from "@/ipc/commit";
import { useConfigEntries } from "@/ipc/config";
import type { Repository } from "@/ipc/types";
import { applyIdentity, localIdentity } from "./actions";
import { ProfileDialog } from "./ProfileDialog";
import { isSameIdentity, type Profile, profiles } from "./profiles";

/** Identities kept by name, such as "Work", to give one to a repository in one click. */
export function ProfilesTab({ repo }: { repo: Repository }) {
  const { t } = useTranslation("config");
  const { items } = profiles.use();
  const identity = useIdentity(repo.id).data;
  const entries = useConfigEntries(repo.id).data;
  if (!identity || !entries) return <SkeletonRows count={4} />;
  const own = localIdentity(entries);
  const hasOwn = Object.keys(own).length > 0;
  const { name, email } = identity;
  const edit = (profile: Profile | null, values?: IdentityProfile) =>
    void openDialog(<ProfileDialog profile={profile} values={values} />);
  const current: IdentityProfile = {
    ...own,
    name: name?.value,
    email: email?.value,
  };
  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 p-pad compact:gap-3">
      <section className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-surface p-4 compact:p-2.5">
        <Avatar name={name?.value ?? "?"} size={36} />
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="text-muted text-sm">{t("profiles.current", { name: repo.name })}</h3>
          <p className="select-text">
            <span className="font-semibold">{name?.value ?? t("profiles.noName")}</span>{" "}
            <span className="text-muted">{email?.value ?? t("profiles.noEmail")}</span>
          </p>
          <p className="text-muted text-sm">
            {t(
              own.name || own.email
                ? "profiles.fromHere"
                : hasOwn
                  ? "profiles.signedHere"
                  : name || email
                    ? "profiles.fromUser"
                    : "profiles.fromNowhere",
            )}
          </p>
        </div>
        {hasOwn && (
          <Button
            size="sm"
            onClick={() => void applyIdentity(repo.id, {}, t("profiles.backToUser", { name: repo.name }))}
          >
            {t("profiles.useUser")}
          </Button>
        )}
        {name && email && !items.some((item) => isSameIdentity(item, current)) && (
          <Button size="sm" onClick={() => edit(null, current)}>
            {t("profiles.keep")}
          </Button>
        )}
      </section>
      {items.length === 0 ? (
        <EmptyState
          className="h-auto"
          icon={UserRound}
          title={t("profiles.none")}
          description={t("profiles.noneHelp")}
          actions={
            <Button variant="primary" icon={Plus} onClick={() => edit(null)}>
              {t("profiles.add")}
            </Button>
          }
        />
      ) : (
        <section>
          <div className="mb-2 flex items-center justify-between gap-3">
            <h3 className="font-semibold text-lg">{t("profiles.title")}</h3>
            <Button size="sm" icon={Plus} onClick={() => edit(null)}>
              {t("profiles.add")}
            </Button>
          </div>
          <Explain className="mb-2">{t("profiles.help")}</Explain>
          <ul className="flex flex-col gap-2">
            {items.map((item) => {
              const isUsed = isSameIdentity(item, own);
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-surface px-3.5 py-2.5 compact:py-1.5"
                >
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="flex items-center gap-2 font-medium">
                      <span className="truncate">{item.label}</span>
                      {isUsed && (
                        <Badge tone="added" icon={Check}>
                          {t("profiles.used")}
                        </Badge>
                      )}
                      {item.signCommits && <Badge>{t("profiles.signs")}</Badge>}
                    </p>
                    <p className="truncate text-muted text-sm">
                      {item.name} &lt;{item.email}&gt;
                    </p>
                  </div>
                  {!isUsed && (
                    <Button
                      size="sm"
                      aria-label={t("profiles.useNamed", { name: item.label })}
                      onClick={() => {
                        const { id: _, label, ...identity } = item;
                        void applyIdentity(
                          repo.id,
                          identity,
                          t("profiles.applied", { name: repo.name, label }),
                        );
                      }}
                    >
                      {t("profiles.use")}
                    </Button>
                  )}
                  <IconButton
                    size="sm"
                    icon={Pencil}
                    label={t("profiles.editNamed", { name: item.label })}
                    onClick={() => edit(item)}
                  />
                  <IconButton
                    size="sm"
                    icon={Trash2}
                    label={t("profiles.deleteNamed", { name: item.label })}
                    onClick={() => profiles.remove(item)}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
