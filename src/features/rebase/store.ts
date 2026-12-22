import { useViewPreference } from "@/stores/settings";

/** The history shows the newest commit first; git writes its list of steps the other way round. */
export const useOrder = () => useViewPreference<"newest" | "oldest">("rebase.order", "newest");
