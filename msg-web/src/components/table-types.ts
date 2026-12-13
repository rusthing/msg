import type { ReactNode } from "react";

/** msg 元数据页使用的轻量列描述；与具体表格实现解耦。 */
export interface ColumnType<T> {
  title: ReactNode;
  key?: string;
  dataIndex?: keyof T | string;
  width?: number;
  fixed?: "left" | "right";
  align?: "left" | "right" | "center";
  ellipsis?: boolean;
  sortable?: boolean;
  className?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  render?: (value: any, record: T, index: number) => ReactNode;
}

export type ColumnsType<T> = ColumnType<T>[];

export interface TablePagination {
  current: number;
  pageSize: number;
  total: number;
  showSizeChanger?: boolean;
  showQuickJumper?: boolean;
  showTotal?: (total: number) => ReactNode;
  onChange?: (page: number, pageSize: number) => void;
}

export interface RowSelection<T> {
  type?: "radio" | "checkbox";
  selectedRowKeys?: string[];
  onChange?: (keys: string[], rows: T[]) => void;
}
