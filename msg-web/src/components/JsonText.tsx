import { prettyJson } from "../utils/format";

/** 表格中的 JSON 摘要；完整格式化内容在详情抽屉查看。 */
export default function JsonText({ value }: { value: unknown }) {
  if (value === undefined || value === null || value === "") return <span className="text-muted">—</span>;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return (
    <span className="block max-w-full truncate font-mono text-[11.5px] text-ink-soft" title={prettyJson(String(text))}>
      {String(text)}
    </span>
  );
}
