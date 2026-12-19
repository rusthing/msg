/**
 * msg 统一规范表格：kit 令牌、满高滚动、吸顶表头、序号、三态排序、
 * 列宽/显隐/密度偏好、刷新与全屏。列定义沿用 msg 元数据形状。
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Maximize2, Minimize2 } from "lucide-react";
import { Pagination } from "@/components/ui/primitives";
import {
  TableTools,
  type TableToolsColumn,
} from "@/components/crud/table-tools";
import {
  readTablePrefs,
  writeTablePrefs,
  type TablePrefs,
} from "@/components/crud/table-prefs";
import { nextColumnSort, toSnakeCase } from "@/components/crud/column-sort";
import type { ColumnSort } from "@/components/crud/column-sort";
import { cn } from "@/lib/utils";
import type { ColumnType, RowSelection, TablePagination } from "./table-types";

export type SpecSort = { field: string; dir: "asc" | "desc" };
export type { ColumnType, ColumnsType, TablePagination, RowSelection } from "./table-types";

export interface SpecTableProps<T extends object> {
  pageKey: string;
  columns: ColumnType<T>[];
  dataSource: T[];
  rowKey?: keyof T | string;
  loading?: boolean;
  minWidth?: number;
  pagination?: TablePagination | false;
  sort?: { field: string; dir: "asc" | "desc" } | null;
  onSortChange?: (next: { field: string; dir: "asc" | "desc" } | null) => void;
  onReload?: () => void;
  rowSelection?: RowSelection<T>;
  onRow?: (record: T) => {
    style?: React.CSSProperties;
    onClick?: (event: MouseEvent<HTMLElement>) => void;
  };
  locale?: { emptyText?: ReactNode };
  seq?: boolean;
  fill?: boolean;
  tools?: Array<"refresh" | "columns" | "density" | "fullscreen">;
}

function valueAt(record: object, path: string | undefined): unknown {
  if (!path) return undefined;
  return path.split(".").reduce<unknown>((value, key) => {
    if (value && typeof value === "object") return (value as Record<string, unknown>)[key];
    return undefined;
  }, record);
}

function columnId<T>(column: ColumnType<T>, index: number): string {
  return column.key ?? (column.dataIndex ? String(column.dataIndex) : `col-${index}`);
}
export function shouldCompactPins(leftWidth: number, rightWidth: number, availableWidth: number): boolean {
  return leftWidth + rightWidth + 160 > availableWidth;
}

export function SpecTable<T extends object>({
  pageKey,
  columns,
  dataSource,
  rowKey = "id",
  loading = false,
  minWidth = 960,
  pagination,
  sort = null,
  onSortChange,
  onReload,
  rowSelection,
  onRow,
  locale,
  seq = true,
  fill = true,
  tools = ["refresh", "columns", "density", "fullscreen"],
}: SpecTableProps<T>) {
  const [prefs, setPrefs] = useState<TablePrefs>(() => readTablePrefs(pageKey));
  const [fullscreen, setFullscreen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const resizeRef = useRef<{ id: string; startX: number; startWidth: number; latest: number; pointerId: number } | null>(null);
  const suppressSortClickRef = useRef(false);
  const prefsRef = useRef(prefs);
  if (!resizeRef.current) prefsRef.current = prefs;

  const toolColumns = useMemo<TableToolsColumn[]>(
    () =>
      columns.map((column, index) => ({
        key: columnId(column, index),
        label: typeof column.title === "string" ? column.title : columnId(column, index),
      })),
    [columns],
  );

  const commitPrefs = (next: TablePrefs) => {
    setPrefs(next);
    // 密度、显隐、顺序和列宽都即时持久化，不依赖「保存」按钮是否被点。
    writeTablePrefs(pageKey, next);
  };

  const ordered = useMemo(() => {
    const hidden = new Set(prefs.hidden);
    const rank = new Map(prefs.order.map((key, index) => [key, index]));
    return columns
      .map((column, index) => ({ column, index, id: columnId(column, index) }))
      .filter(({ id }) => !hidden.has(id))
      .sort((a, b) => (rank.get(a.id) ?? a.index) - (rank.get(b.id) ?? b.index));
  }, [columns, prefs]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = resizeRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const width = Math.min(720, Math.max(72, Math.round(drag.startWidth + event.clientX - drag.startX)));
      if (width === drag.latest) return;
      drag.latest = width;
      // 同步更新 ref：pointermove 与 pointerup 可能在同一事件任务内连续到达，
      // 不能等 React render 后再从 prefsRef 取旧 widths。
      const next = { ...prefsRef.current, widths: { ...prefsRef.current.widths, [drag.id]: width } };
      prefsRef.current = next;
      setPrefs(next);
    };
    const finishResize = (event: PointerEvent) => {
      const drag = resizeRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      resizeRef.current = null;
      writeTablePrefs(pageKey, prefsRef.current);
      // 浏览器可能在 pointerup 后把 click 派发到 th；捕获阶段吞掉这一次排序。
      suppressSortClickRef.current = true;
      window.setTimeout(() => { suppressSortClickRef.current = false; }, 0);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finishResize);
    window.addEventListener("pointercancel", finishResize);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finishResize);
      window.removeEventListener("pointercancel", finishResize);
    };
  }, [pageKey]);

  const beginResize = (event: ReactPointerEvent<HTMLSpanElement>, id: string, width: number) => {
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* 合成事件/不支持指针捕获时仍使用 window 监听 */ }
    resizeRef.current = { id, startX: event.clientX, startWidth: width, latest: width, pointerId: event.pointerId };
  };

  const pager = pagination || null;
  const total = pager?.total ?? dataSource.length;

  const leftOffsets = new Map<string, number>();
  let leftOffset = (rowSelection ? 48 : 0) + (seq ? 56 : 0);
  for (const { column, id } of ordered) {
    if (column.fixed !== "left") continue;
    leftOffsets.set(id, leftOffset);
    leftOffset += prefs.widths[id] ?? column.width ?? 160;
  }
  const rightOffsets = new Map<string, number>();
  let rightOffset = 0;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const item = ordered[index];
    if (!item || item.column.fixed !== "right") continue;
    rightOffsets.set(item.id, rightOffset);
    rightOffset += prefs.widths[item.id] ?? item.column.width ?? 160;
  }

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const sync = () => {
      const pinnedWidth = (selector: string) => [...scroll.querySelectorAll<HTMLElement>(selector)].reduce(
        (sum, cell) => sum + (getComputedStyle(cell).display === "none" ? 0 : cell.getBoundingClientRect().width),
        0,
      );
      const leftWidth = pinnedWidth("thead th.msg-sticky-left, thead th.msg-seq");
      const rightWidth = pinnedWidth("thead th.msg-sticky-right");
      scroll.toggleAttribute("data-compact-pins", shouldCompactPins(leftWidth, rightWidth, scroll.clientWidth));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(scroll);
    const head = scroll.querySelector("thead tr");
    if (head) observer.observe(head);
    return () => observer.disconnect();
  }, [ordered, prefs.widths, seq, rowSelection, fullscreen]);

  return (
    <div
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col",
        fill && "h-full flex-1",
        fullscreen && "fixed inset-0 z-[70] bg-surface p-4",
      )}
      data-spec-table={pageKey}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 pb-2">
        <span className="text-[11.5px] text-muted">{loading ? "正在加载…" : ""}</span>
        <div className="flex items-center gap-1">
          <TableTools
            columns={toolColumns}
            prefs={prefs}
            onPrefsChange={commitPrefs}
            onDensityChange={(density) => commitPrefs({ ...prefs, density })}
            onSave={() => writeTablePrefs(pageKey, prefs)}
            onReset={() => {
              const next = readTablePrefs(pageKey);
              commitPrefs({ ...next, hidden: [], order: [], widths: {} });
            }}
            onRefresh={onReload ?? (() => undefined)}
            refreshing={loading}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen((value) => !value)}
          />
          {!tools.includes("fullscreen") && fullscreen ? (
            <button type="button" aria-label="退出全屏" onClick={() => setFullscreen(false)}>
              <Minimize2 size={14} />
            </button>
          ) : null}
          {tools.includes("fullscreen") ? null : fullscreen ? null : <Maximize2 className="hidden" />}
        </div>
      </div>

      <div ref={scrollRef} className="msg-table-scroll min-h-0 flex-1 overflow-auto rounded-lg border border-line">
        <table
          className={cn("msg-spec-table w-full table-fixed border-separate border-spacing-0 text-left", `msg-density-${prefs.density}`)}
          style={{ minWidth }}
        >
          <colgroup>
            {rowSelection ? <col style={{ width: 48 }} /> : null}
            {seq ? <col style={{ width: 56 }} /> : null}
            {ordered.map(({ column, id }) => (
              <col key={id} style={{ width: prefs.widths[id] ?? column.width }} />
            ))}
          </colgroup>
          <thead className="table-head">
            <tr>
              {rowSelection ? <th className="msg-sticky-left z-[6] w-12 bg-sunken px-2 py-2" style={{ left: 0 }} /> : null}
              {seq ? <th className="msg-seq z-[6] w-14 bg-sunken px-3 py-2 text-right" style={{ left: rowSelection ? 48 : 0 }}>序号</th> : null}
              {ordered.map(({ column, id }) => {
                const dataIndex = column.dataIndex ? String(column.dataIndex) : "";
                const sortKey = dataIndex ? toSnakeCase(dataIndex) : "";
                const active = sortKey && sort?.field === sortKey ? sort.dir : null;
                const sortable = Boolean(onSortChange && dataIndex && column.sortable !== false && column.key !== "actions");
                const activateSort = () => {
                  if (!onSortChange) return;
                  const current: ColumnSort | null = sort ? { key: sort.field, direction: sort.dir } : null;
                  const next = nextColumnSort(current, sortKey);
                  onSortChange(next ? { field: next.key, dir: next.direction } : null);
                };
                return (
                  <th
                    key={id}
                    aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : sortable ? "none" : undefined}
                    tabIndex={sortable ? 0 : undefined}
                    onClickCapture={sortable ? (event) => {
                      if (suppressSortClickRef.current) {
                        event.preventDefault();
                        event.stopPropagation();
                      }
                    } : undefined}
                    onClick={sortable ? activateSort : undefined}
                    onKeyDown={sortable ? (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        activateSort();
                      }
                    } : undefined}
                    className={cn(
                      "relative whitespace-nowrap border-b border-line bg-sunken px-3 py-2 text-[11px] font-medium text-muted",
                      column.align === "right" && "text-right",
                      column.align === "center" && "text-center",
                      sortable && "cursor-pointer select-none hover:text-ink",
                      column.fixed === "right" && "msg-sticky-right",
                      column.fixed === "left" && "msg-sticky-left",
                    )}
                    style={{
                      width: prefs.widths[id] ?? column.width,
                      minWidth: prefs.widths[id] ?? column.width,
                      left: column.fixed === "left" ? leftOffsets.get(id) : undefined,
                      right: column.fixed === "right" ? rightOffsets.get(id) : undefined,
                    }}
                  >
                    <span className={cn("inline-flex items-center gap-1", column.align === "right" && "justify-end")}>
                      {column.title}
                      {sortable ? (
                        <span className="flex flex-col leading-none" aria-hidden>
                          <ChevronUp size={10} className={active === "asc" ? "text-accent" : "opacity-30"} />
                          <ChevronDown size={10} className={active === "desc" ? "text-accent" : "-mt-0.5 opacity-30"} />
                        </span>
                      ) : null}
                    </span>
                    {column.key !== "actions" && column.dataIndex !== "actions" ? (
                      <span
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`调整${typeof column.title === "string" ? column.title : id}列宽`}
                        title="拖拽调整列宽"
                        className="absolute inset-y-0 right-0 z-[7] w-2 cursor-col-resize touch-none"
                        onPointerDown={(event) => beginResize(event, id, prefs.widths[id] ?? column.width ?? 160)}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                      />
                    ) : null}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {dataSource.map((record, rowIndex) => {
              const key = String(valueAt(record, String(rowKey)) ?? rowIndex);
              const rowProps = onRow?.(record);
              const selected = rowSelection?.selectedRowKeys?.includes(key);
              return (
                <tr
                  key={key}
                  style={rowProps?.style}
                  onClick={rowProps?.onClick}
                  className={cn("group hover:bg-row-hover", rowSelection && "cursor-pointer", selected && "bg-accent-soft/60")}
                >
                  {rowSelection ? (
                    <td className="msg-sticky-left z-[1] w-12 border-b border-line bg-surface px-2 py-2 text-center group-hover:bg-row-hover" style={{ left: 0 }}>
                      <input
                        type="radio"
                        aria-label={`选择第 ${rowIndex + 1} 行`}
                        checked={Boolean(selected)}
                        onChange={() => rowSelection?.onChange?.([key], [record])}
                        onClick={(event) => event.stopPropagation()}
                      />
                    </td>
                  ) : null}
                  {seq ? (
                    <td className="msg-seq z-[1] w-14 border-b border-line bg-surface px-3 py-2 text-right font-mono text-[11px] text-muted group-hover:bg-row-hover" style={{ left: rowSelection ? 48 : 0 }}>
                      {rowIndex + 1}
                    </td>
                  ) : null}
                  {ordered.map(({ column, id }) => {
                    const raw = valueAt(record, column.dataIndex ? String(column.dataIndex) : column.key);
                    const content = column.render ? column.render(raw, record, rowIndex) : (raw as ReactNode);
                    return (
                      <td
                        key={id}
                        className={cn(
                          "border-b border-line px-3 py-2.5 text-[12.5px] text-ink-soft",
                          column.align === "right" && "text-right",
                          column.align === "center" && "text-center",
                          column.ellipsis && "max-w-0 truncate",
                          column.fixed === "right" && "msg-sticky-right bg-surface group-hover:bg-row-hover",
                          column.fixed === "left" && "msg-sticky-left bg-surface group-hover:bg-row-hover",
                        )}
                        style={{
                          width: prefs.widths[id] ?? column.width,
                          left: column.fixed === "left" ? leftOffsets.get(id) : undefined,
                          right: column.fixed === "right" ? rightOffsets.get(id) : undefined,
                        }}
                        title={column.ellipsis && (typeof raw === "string" || typeof raw === "number") ? String(raw) : undefined}
                      >
                        {content ?? "—"}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {!loading && dataSource.length === 0 ? (
              <tr>
                <td colSpan={ordered.length + (seq ? 1 : 0) + (rowSelection ? 1 : 0)} className="px-4 py-12 text-center">
                  {locale?.emptyText ?? <span className="text-[12.5px] text-muted">暂无数据</span>}
                </td>
              </tr>
            ) : null}
            {loading && dataSource.length === 0 ? (
              <tr>
                <td colSpan={ordered.length + (seq ? 1 : 0) + (rowSelection ? 1 : 0)} className="px-4 py-12 text-center text-[12.5px] text-muted">
                  正在加载…
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {!pager ? (
        <div className="flex shrink-0 items-center border-t border-line px-3 py-2 text-[12px] text-muted">
          <span>共 {total} 条</span>
        </div>
      ) : null}

      {pager ? (
        <Pagination
          page={pager.current}
          size={pager.pageSize}
          total={pager.total}
          onChange={(page) => pager.onChange?.(page, pager.pageSize)}
          onSizeChange={pager.onChange ? (size) => pager.onChange?.(1, size) : undefined}
        />
      ) : null}
    </div>
  );
}

export default SpecTable;
