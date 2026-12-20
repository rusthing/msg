/**
 * 目录选择面板（msg 侧适配层）。
 *
 * 面板本体是 kit 分发的 `picker/ManagedPicker`（与 adm 用户管理页同一套）；
 * 这里只把 msg 的 `DirectoryBundle` 映射成它的通用 props，不另立一份组件实现。
 *
 * 口径与列表页一致：候选集合一次给出、前端搜索分页（选择器不是业务列表，
 * 不做服务端分页），停用主体不进候选，但已保存的历史值仍显示原名字。
 */
import { ManagedPicker, type PickerColumn } from './ManagedPicker';
import type { DirectoryBundle, DirectoryEntry, DirectoryKind } from '../../api/directory';

interface DirectoryPickerProps {
  value?: string | null;
  onChange?: (value: string) => void;
  bundle: DirectoryBundle;
  /** 目录种类；业务外键（消息/渠道/投递）没有固定种类时不传。 */
  kind?: DirectoryKind;
  /** 右表第一列表头，默认「名称」。 */
  nameLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  allowClear?: boolean;
  placeholder?: string;
  title?: string;
  emptyText?: string;
  className?: string;
  /** 筛选栏等紧凑场景。 */
  compact?: boolean;
}

/** 搜索时参与匹配的文本：名称、编码、路径、分组名与 ID 都算。 */
function searchText(entry: DirectoryEntry): string {
  return [entry.label, entry.name, entry.detail, entry.treeCode, entry.code, entry.groupLabel, entry.id]
    .filter(Boolean)
    .join(' ');
}

export function DirectoryPicker({
  value,
  onChange,
  bundle,
  kind,
  nameLabel = '名称',
  loading = false,
  disabled = false,
  allowClear = true,
  placeholder = '请选择',
  title = '请选择',
  emptyText = '没有匹配的选项',
  className,
  compact = false,
}: DirectoryPickerProps) {
  const current = value === undefined || value === null ? '' : String(value);

  /** 停用的主体不再可选，但触发器要能显示历史值的名字。 */
  const items = bundle.entries.filter((entry) => entry.enabled !== false);
  const byId = (id: string) => bundle.entries.find((entry) => entry.id === id);

  const columns: PickerColumn<DirectoryEntry>[] = [
    {
      key: 'name',
      label: nameLabel,
      className: 'w-[55%]',
      render: (entry) => (
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{entry.label}</span>
          {kind === 'role' && entry.groupLabel ? (
            <span className="truncate text-[11px] text-muted">{entry.groupLabel}</span>
          ) : kind === 'org' && entry.treeCode ? (
            <span className="truncate font-mono text-[11px] text-muted">{entry.treeCode}</span>
          ) : kind === undefined && entry.detail ? (
            <span className="truncate text-[11px] text-muted">{entry.detail}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'id',
      label: 'ID',
      render: (entry) => (
        <span className="font-mono text-[11px] text-muted">
          {kind === 'org' ? (entry.treeCode ?? entry.detail ?? '--') : (entry.detail ?? '--')}
        </span>
      ),
    },
  ];

  return (
    <ManagedPicker<DirectoryEntry>
      value={current}
      onChange={(next) => onChange?.(next)}
      items={items}
      rowId={(entry) => entry.id}
      rowLabel={(entry) => entry.label}
      rowSearchText={searchText}
      selectedLabel={(id) => byId(id)?.label}
      columns={columns}
      tree={bundle.tree}
      treeTitle={kind === 'role' ? '角色分组' : '组织'}
      treeEmptyText={kind === 'role' ? '暂无角色分组' : '暂无组织'}
      rowGroups={(entry) => bundle.groupsByEntry.get(entry.id) ?? []}
      realms={bundle.realms}
      rowRealms={(entry) => bundle.realmsByEntry?.get(entry.id) ?? []}
      treeNodeRealms={(node) => bundle.realmsByTree?.get(node.id) ?? []}
      title={title}
      placeholder={placeholder}
      searchPlaceholder={kind === 'user' ? '搜索姓名、工号或 ID' : '搜索名称、编码或 ID'}
      loading={loading}
      disabled={disabled}
      allowClear={allowClear}
      compact={compact}
      className={className}
      emptyText={emptyText}
    />
  );
}
