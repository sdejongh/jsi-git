import i18n from "i18next";
import { toast } from "@/components";

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
  toast({ title: i18n.t("components:copied"), tone: "success", duration: 2000 });
}
