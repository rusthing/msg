import type { Row } from "../api/types";
import { cn } from "@/lib/utils";

export const ALL_SOURCES = "";

export interface SourceTabsProps {
  sources: Row[];
  value: string;
  onChange: (sourceId: string) => void;
}

export default function SourceTabs({ sources, value, onChange }: SourceTabsProps) {
  const items = [
    { id: ALL_SOURCES, label: "全部来源" },
    ...sources.map((source) => ({
      id: String(source.id),
      label: String(source.name || source.code || source.id),
    })),
  ];
  return (
    <div role="tablist" aria-label="事件来源" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line">
      {items.map((item) => (
        <button
          key={item.id || "all"}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          onClick={() => onChange(item.id)}
          className={cn(
            "relative whitespace-nowrap px-3 py-2 text-[12.5px] transition-colors",
            value === item.id ? "font-medium text-accent-strong" : "text-muted hover:text-ink",
          )}
        >
          {item.label}
          {value === item.id && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent" />}
        </button>
      ))}
    </div>
  );
}
