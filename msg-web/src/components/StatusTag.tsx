import { Badge } from "@/components/ui/primitives";
import type { DicItem } from "../dic";
import { dicItem } from "../dic";
import { EMPTY } from "../utils/format";

const TONE: Record<string, "neutral" | "success" | "warn" | "danger" | "info" | "violet"> = {
  success: "success",
  green: "success",
  processing: "info",
  blue: "info",
  warning: "warn",
  orange: "warn",
  error: "danger",
  red: "danger",
  default: "neutral",
};

export default function StatusTag({ dic, value }: { dic: DicItem[]; value?: number | null }) {
  if (value === null || value === undefined) return <Badge>{EMPTY}</Badge>;
  const item = dicItem(dic, value);
  if (!item) return <Badge tone="warn">未知({value})</Badge>;
  return <Badge tone={TONE[item.color ?? "default"] ?? "neutral"}>{item.label}</Badge>;
}
