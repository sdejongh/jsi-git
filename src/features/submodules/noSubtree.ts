import i18n from "i18next";
import { toast } from "@/components";

export const sayNoSubtree = () =>
  toast({
    title: i18n.t("submodules:subtree.missing"),
    description: i18n.t("submodules:subtree.notInstalled"),
  });
