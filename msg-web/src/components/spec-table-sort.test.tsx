import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SpecTable } from "./SpecTable";

describe("SpecTable 排序表头", () => {
  it("仅可排序列进入 Tab 顺序并暴露排序方向", () => {
    const html = renderToStaticMarkup(createElement(SpecTable<{ id: string }>, {
      pageKey: "sort-semantics-test",
      rowKey: "id",
      dataSource: [],
      sort: { field: "create_ms", dir: "asc" },
      onSortChange: vi.fn(),
      columns: [
        { title: "创建时间", dataIndex: "createMs", key: "createMs" },
        { title: "操作", dataIndex: "id", key: "actions", sortable: false },
      ],
    }));
    expect(html).toContain('aria-sort="ascending"');
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  });
});
