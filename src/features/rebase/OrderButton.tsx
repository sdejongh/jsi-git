import { ArrowDownNarrowWide, ArrowUpNarrowWide } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/components";
import { useOrder } from "./store";

export function OrderButton() {
  const { t } = useTranslation("rebase");
  const [order, setOrder] = useOrder();
  const isOldest = order === "oldest";
  return (
    <IconButton
      icon={isOldest ? ArrowUpNarrowWide : ArrowDownNarrowWide}
      size="sm"
      label={t(isOldest ? "order.toNewest" : "order.toOldest")}
      onClick={() => setOrder(isOldest ? "newest" : "oldest")}
    />
  );
}
