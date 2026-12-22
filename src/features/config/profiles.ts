import i18n from "i18next";
import type { IdentityProfile } from "@/bindings/IdentityProfile";
import { toast } from "@/components";
import { createPreferences } from "@/stores/settings";

/** An identity with the name the user gave it. Never holds a secret: a signing key is named by its path or id. */
export interface Profile extends IdentityProfile {
  id: string;
  label: string;
}

const preferences = createPreferences<{ items: Profile[] }>("identityProfiles", { items: [] });

export const profiles = {
  use: preferences.use,
  save: (profile: Profile) => {
    const { items } = preferences.get();
    const isKnown = items.some(({ id }) => id === profile.id);
    preferences.set({
      items: isKnown ? items.map((item) => (item.id === profile.id ? profile : item)) : [...items, profile],
    });
  },
  remove: (profile: Profile) => {
    const { items } = preferences.get();
    preferences.set({ items: items.filter(({ id }) => id !== profile.id) });
    toast({
      tone: "success",
      title: i18n.t("config:profiles.deleted", { name: profile.label }),
      onUndo: () => preferences.set({ items }),
    });
  },
};

const fields = ["name", "email", "signingKey", "signingFormat", "signCommits", "signTags"] as const;

export const isSameIdentity = (a: IdentityProfile, b: IdentityProfile) =>
  fields.every((field) => (a[field] || undefined) === (b[field] || undefined));
