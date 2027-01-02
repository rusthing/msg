/**
 * # 消息目标（消息多选 + 标准表格）
 *
 * 左栏是消息列表（来源页签 + 关键字搜索 + 消息分类 + 事件分组过滤 + 多选）：勾选一条或多条消息，勾选结果就是右栏的
 * 查询范围；一条都没勾时右栏为空态（不展示「全部消息的目标」兜底）。
 * 右栏是所选消息的接收目标，统一用 SpecTable 标准表格系列：列筛选、多表头排序、跨页多选、
 * 导出（当前筛选 / 导出所选）、工具四件套与分页左下角总数；批量操作支持改渠道、复制到其他
 * 消息、删除（审核口令）。
 *
 * 新增弹窗里的「所属消息」可多选（默认带入左栏已选消息），保存时逐条创建并汇总失败原因；
 * 编辑弹窗里保持单选（把这条目标改归属到另一条消息）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PageQuery } from '@/lib/api-types';
import { Check, Plus, X } from 'lucide-react';

import { useToast } from '@/components/ui/overlay';
import { AuditPasswordField, verifyAuditPassword } from '@/components/ui/audit-password';
import { AutoComplete, Descriptions, Drawer, Input, Modal, Select } from '../components/ui/compat';
import {
  Badge,
  Button,
  EmptyState,
  ErrorBlock,
  Field,
  LoadingBlock,
  ResetFiltersButton,
  SearchInput,
} from '../components/ui/primitives';
import { OptionButtons } from '../components/ui/OptionButtons';
import { SplitPane } from '../components/ui/split-pane';
import { SpecTable, specColumnFilterParams, type SpecColumn, type SpecSort } from '../components/SpecTable';
import { listImportConfig } from '@/lib/list-import';
import type { ColumnFilterValues } from '@/components/crud/column-filter';
import { crudOf } from '../api/crud';
import { loadDirectory, type DirectoryEntry, type DirectoryKind } from '../api/directory';
import type { Row } from '../api/types';
import { DirectoryPicker } from '../components/picker/directory-picker';
import SourceTabs, { ALL_SOURCES } from '../components/SourceTabs';
import { columnValuesLoader } from '@/lib/crud-api';
import { usePagedQuery } from '@/lib/usePagedQuery';
import { useAsync } from '@/lib/useAsync';
import { useDirectoryOptions } from '../hooks/useDirectoryOptions';
import { useEventSources } from '../hooks/useEventSources';
import { errorMessage, formatMs, shortId } from '@/lib/format';
import { keywordMatcher } from '@/lib/keyword';
import { orderByParam } from '@/lib/table-sort';
import { cn } from '@/lib/utils';
import {
  CONDITION_KEY_DEFS,
  buildMatchLabels,
  categoryLabel,
  channelLabel,
  channelTypeLabel,
  commonChannelIds,
  conditionValueOptions,
  conditionValuePlaceholder,
  defaultTargetMode,
  describeCondition,
  eventGroupFilterOptions,
  eventGroupLabel,
  filterMessageList,
  messageCategoryLabel,
  messageCategoryTone,
  messageScopeParams,
  modesForCategory,
  parseConditions,
  reconcileEventGroupFilter,
  sortMessageCategories,
  splitTargetKeys,
  subjectSourceOf,
  targetModeOf,
  targetRuleKey,
  toggleMessageSelection,
  UNGROUPED_EVENT_GROUP,
  type ConditionDescription,
  type ConditionRow,
  type MessageCategoryTone,
  type TargetMode,
} from './message-target-model';

/** 条件字段候选项：中文名放前面，输入 policy 也能搜到键 */
const CONDITION_KEY_OPTIONS = CONDITION_KEY_DEFS.map((definition) => ({
  value: definition.key,
  label: `${definition.label}（${definition.key}）`,
}));

/** 左栏消息行上「消息分类」小标签的圆点颜色 */
const MESSAGE_CATEGORY_DOT_CLASS: Record<MessageCategoryTone, string> = {
  neutral: 'bg-muted',
  danger: 'bg-danger',
  info: 'bg-info',
  violet: 'bg-violet',
};

const targetApi = crudOf('/msg/message-target');
const targetSearchApi = crudOf('/msg/message-target/search');
const bindingApi = crudOf('/msg/message-target-channel');
const messageApi = crudOf('/msg/message');
const messageCategoryApi = crudOf('/msg/message-category');
const eventGroupApi = crudOf('/msg/event-group');
const categoryApi = crudOf('/msg/target-category');
const channelApi = crudOf('/msg/channel');
const categoryChannelApi = crudOf('/msg/target-category-channel');

interface TargetOptions {
  messages: Row[];
  messageCategories: Row[];
  categories: Row[];
  channels: Row[];
  categoryChannels: Row[];
  bindings: Row[];
  targets: Row[];
  failed: boolean;
}

const EMPTY_TARGET_OPTIONS: TargetOptions = {
  messages: [],
  messageCategories: [],
  categories: [],
  channels: [],
  categoryChannels: [],
  bindings: [],
  targets: [],
  failed: false,
};

type DirectoryNameMaps = Partial<Record<DirectoryKind, Map<string, DirectoryEntry>>>;

interface TargetDraft {
  /** 所属消息：新增时可多选（逐条创建），编辑时只保留一条 */
  messageIds: string[];
  targetCategoryId: string;
  targetMode: TargetMode;
  targetId: string;
  conditions: ConditionRow[];
  channelIds: string[];
}

const EMPTY_DRAFT: TargetDraft = {
  messageIds: [],
  targetCategoryId: '',
  targetMode: 'pick',
  targetId: '',
  conditions: [],
  channelIds: [],
};

interface FormErrors {
  messages?: string;
  category?: string;
  target?: string;
  channels?: string;
  conditions?: string;
}

interface ResolvedTarget {
  mode: TargetMode;
  categoryName: string;
  name: string;
  detail?: string;
  missing?: boolean;
  disabled?: boolean;
  mono?: boolean;
}

interface ChannelItem {
  id: string;
  name: string;
  enabled: boolean;
  missing?: boolean;
}

interface BatchFailure {
  key: string;
  label: string;
  reason: unknown;
}

function BatchFailureList({ items }: { items: BatchFailure[] }) {
  if (items.length === 0) return null;
  return (
    <span className="block space-y-0.5">
      {items.slice(0, 3).map((item) => (
        <span key={item.key} className="block">
          {item.label}：{errorMessage(item.reason)}
        </span>
      ))}
      {items.length > 3 ? <span className="block">…另有 {items.length - 3} 条失败</span> : null}
    </span>
  );
}

function ConditionChip({ desc }: { desc: ConditionDescription }) {
  return (
    <span
      title={desc.raw}
      className="inline-flex max-w-full flex-wrap items-baseline gap-x-1 gap-y-0.5 rounded border border-line bg-sunken px-1.5 py-0.5 text-[11.5px] leading-4"
    >
      <span className="text-muted">{desc.label}</span>
      <span className="text-muted">=</span>
      <span className="break-all text-ink-soft">{desc.value}</span>
    </span>
  );
}

function ChannelChip({ item }: { item: ChannelItem }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11.5px] leading-4',
        item.missing
          ? 'border-danger/25 bg-danger-soft text-danger'
          : item.enabled === false
            ? 'border-warn/25 bg-warn-soft text-warn'
            : 'border-line bg-sunken text-ink-soft',
      )}
    >
      {item.name}
      {item.missing ? '（已删除）' : item.enabled === false ? '（已停用）' : null}
    </span>
  );
}

function ChannelPicker({
  channels,
  value,
  onChange,
}: {
  channels: Row[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  if (!channels.length) {
    return <p className="text-[12.5px] text-muted">还没有配置任何渠道，请先到「渠道」里添加。</p>;
  }
  return (
    <div role="group" aria-label="投递渠道" className="flex flex-wrap gap-2">
      {channels.map((channel) => {
        const id = String(channel.id);
        const active = value.includes(id);
        const disabled = channel.enabled === false;
        return (
          <button
            key={id}
            type="button"
            role="checkbox"
            aria-checked={active}
            disabled={disabled && !active}
            title={
              disabled
                ? active
                  ? '渠道已停用，点击可移除已绑定'
                  : '渠道已停用，不能新绑定'
                : undefined
            }
            onClick={() => onChange(active ? value.filter((item) => item !== id) : [...value, id])}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12.5px] transition-colors',
              active
                ? 'border-accent bg-accent-soft text-accent-strong'
                : 'border-line bg-surface text-ink-soft hover:border-line-strong',
              disabled && !active && 'cursor-not-allowed opacity-45',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'grid size-3.5 place-items-center rounded border',
                active ? 'border-accent bg-accent text-white' : 'border-line-strong bg-surface',
              )}
            >
              {active ? <Check className="size-2.5" strokeWidth={3} /> : null}
            </span>
            <span>{channelLabel(channel)}</span>
            <span className="text-[11px] font-normal text-muted">
              {channelTypeLabel(channel.channelType)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 所属消息选择器：带搜索的勾选列表（multiple=false 时是单选）。
 * 弹窗里「所属消息」「复制到消息」共用，默认值传入调用方当前的勾选值。
 */
function MessagePicker({
  messages,
  value,
  onChange,
  multiple = true,
}: {
  messages: Row[];
  value: string[];
  onChange: (next: string[]) => void;
  multiple?: boolean;
}) {
  const [searchText, setSearchText] = useState('');
  const [keyword, setKeyword] = useState('');

  const byId = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of messages) map.set(String(row.id), row);
    return map;
  }, [messages]);

  const visible = useMemo(() => {
    const matches = keywordMatcher(keyword);
    return messages.filter((row) =>
      matches(`${String(row.name ?? '')}\n${String(row.eventCode ?? '')}`),
    );
  }, [messages, keyword]);

  const toggle = (id: string) => {
    if (multiple) {
      onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
    } else {
      onChange([id]);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface">
      <div className="max-h-[88px] min-h-[38px] overflow-y-auto border-b border-line px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {value.length === 0 ? (
            <span className="text-[12px] text-muted">未选择消息</span>
          ) : (
            value.map((id) => {
              const message = byId.get(id);
              const name = message
                ? String(message.name || message.eventCode || shortId(id))
                : `消息 #${shortId(id)}`;
              return (
                <span
                  key={id}
                  className="inline-flex max-w-full items-center gap-1 rounded-full border border-accent/30 bg-accent-soft px-2 py-0.5 text-[11.5px] text-accent-strong"
                >
                  <span className="max-w-[220px] truncate" title={name}>
                    {name}
                  </span>
                  <button
                    type="button"
                    aria-label={`移除 ${name}`}
                    title="移除"
                    onClick={() => onChange(value.filter((item) => item !== id))}
                    className="grid size-3.5 shrink-0 place-items-center rounded-full text-accent-strong/70 transition-colors hover:bg-surface hover:text-accent-strong"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              );
            })
          )}
        </div>
      </div>
      <div className="px-2 py-1.5">
        <SearchInput
          value={searchText}
          onChange={setSearchText}
          onEnter={(next) => setKeyword(next ?? searchText)}
          onEscape={() => {
            setSearchText('');
            setKeyword('');
          }}
          placeholder="搜索消息名称或事件编码"
          ariaLabel={multiple ? '搜索所属消息' : '搜索消息'}
        />
      </div>
      <div className="max-h-[156px] overflow-y-auto border-t border-line/70 px-1 py-1">
        {visible.length === 0 ? (
          <p className="px-2 py-3 text-center text-[12px] text-muted">没有匹配的消息</p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {visible.map((message) => {
              const id = String(message.id);
              const active = value.includes(id);
              const name = String(message.name || message.eventCode || shortId(id));
              const eventCode = String(message.eventCode ?? '');
              return (
                <label
                  key={id}
                  title={eventCode ? `${name}（${eventCode}）` : name}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[12px] transition-colors',
                    active ? 'bg-accent-soft text-accent-strong' : 'text-ink hover:bg-sunken',
                  )}
                >
                  <input
                    type={multiple ? 'checkbox' : 'radio'}
                    name={multiple ? undefined : 'target-message-single'}
                    checked={active}
                    onChange={() => toggle(id)}
                    className="size-3.5 shrink-0 accent-[var(--color-accent)]"
                  />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {eventCode ? (
                    <span className="truncate font-mono text-[10.5px] text-muted">{eventCode}</span>
                  ) : null}
                  {message.enabled === false ? (
                    <span className="shrink-0 text-[10.5px] text-warn">停用</span>
                  ) : null}
                </label>
              );
            })}
          </div>
        )}
      </div>
      <div className="border-t border-line bg-sunken/40 px-2 py-1 text-right text-[11px] text-muted">
        已选 {value.length} 条
        {multiple ? '（可多选）' : '（单选）'}
      </div>
    </div>
  );
}

/** # 消息目标页 */
/** 列表导入：经 adm 代理走 IEH，逐行调用 `POST /msg/message-target`。 */
const messageTargetImportConfig = listImportConfig({
  prefix: '/msg/message-target',
  title: '消息目标',
  columns: [
    { label: '消息ID', field: 'messageId', required: true },
    { label: '目标类别ID', field: 'targetCategoryId', required: true },
    { label: '目标标识', field: 'targetId' },
  ],
});

export interface MessageTargetPageProps {
  /**
   * 单消息模式（消息详情「接收目标」tab）：左侧消息列表收起，只展示这一条消息的接收目标，
   * 新增时所属消息固定为当前消息；批量改渠道 / 复制到其他消息 / 删除与主从页同一套。
   */
  fixedMessageId?: string;
}

export default function MessageTargetPage({ fixedMessageId }: MessageTargetPageProps = {}) {
  const locked = Boolean(fixedMessageId);
  const toast = useToast();
  const { sources } = useEventSources();
  const [activeSourceId, setActiveSourceId] = useState(ALL_SOURCES);
  const [activeMessageCategoryId, setActiveMessageCategoryId] = useState('');
  const [activeEventGroupId, setActiveEventGroupId] = useState('');
  const [searchText, setSearchText] = useState('');
  const [keyword, setKeyword] = useState('');
  /** 左栏已选消息（多选）：空数组表示未选，此时右栏为空态；单消息模式下固定为当前消息 */
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>(() =>
    fixedMessageId ? [fixedMessageId] : [],
  );

  const loadOptions = useCallback(async (): Promise<TargetOptions> => {
    const results = await Promise.allSettled([
      messageApi.list(),
      messageCategoryApi.page({ _page: 1, _size: 200 }).then((page) => page.list),
      categoryApi.list(),
      channelApi.list(),
      categoryChannelApi.list(),
      bindingApi.list(),
      targetApi.list(),
    ]);
    const pick = (index: number): Row[] => {
      const result = results[index];
      return result.status === 'fulfilled' ? (result.value as Row[]) : [];
    };
    return {
      messages: pick(0),
      messageCategories: pick(1),
      categories: pick(2),
      channels: pick(3),
      categoryChannels: pick(4),
      bindings: pick(5),
      targets: pick(6),
      failed: results.some((result) => result.status === 'rejected'),
    };
  }, []);
  const {
    data: options,
    loading: optionsLoading,
    reload: reloadOptions,
  } = useAsync(loadOptions, [], EMPTY_TARGET_OPTIONS, 'msg-message-target-options');

  /**
   * 事件分组：左栏消息按事件分组筛选（随来源页签联动）。
   * 单独加载且失败时静默降级为空，不让没有事件分组查询权限的用户看到整页「部分选项加载失败」。
   */
  const { data: eventGroups } = useAsync<Row[]>(
    async () => {
      try {
        const page = await eventGroupApi.page({ _page: 1, _size: 500 });
        return page.list;
      } catch {
        try {
          return await eventGroupApi.list();
        } catch {
          return [];
        }
      }
    },
    [],
    [],
    'msg-message-target-event-groups',
    { enabled: !locked },
  );

  /** 目录名称只用于把列表里的「用户/角色/组织 ID」翻成人看得懂的名字 */
  const { data: directoryNameMaps } = useAsync<DirectoryNameMaps>(
    async () => {
      const kinds: DirectoryKind[] = ['user', 'role', 'org'];
      const results = await Promise.allSettled(kinds.map((kind) => loadDirectory(kind)));
      const next: DirectoryNameMaps = {};
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          next[kinds[index]] = new Map(result.value.map((entry) => [entry.id, entry]));
        }
      });
      return next;
    },
    [],
    {},
    'msg-message-target-directory-names',
  );

  const messageRows = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of options.messages) {
      map.set(String(row.id), row);
    }
    return map;
  }, [options.messages]);

  const messageLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of options.messages) {
      map.set(String(row.id), String(row.name || row.eventCode || shortId(String(row.id))));
    }
    return map;
  }, [options.messages]);

  const messageNameOf = useCallback(
    (id: unknown) => {
      const key = String(id ?? '');
      return messageLabels.get(key) ?? `消息 #${shortId(key)}`;
    },
    [messageLabels],
  );

  const messageCategoryRows = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of options.messageCategories) {
      map.set(String(row.id), row);
    }
    return map;
  }, [options.messageCategories]);

  const messageCategoryOptions = useMemo(
    () =>
      sortMessageCategories(options.messageCategories).map((row) => ({
        value: String(row.id),
        label: messageCategoryLabel(row),
      })),
    [options.messageCategories],
  );

  const eventGroupRows = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of eventGroups) {
      map.set(String(row.id), row);
    }
    return map;
  }, [eventGroups]);

  /** 左栏事件分组选项：选了具体来源只列该来源的分组，全部来源按来源分组列 */
  const eventGroupOptions = useMemo(
    () => eventGroupFilterOptions(eventGroups, sources, activeSourceId),
    [eventGroups, sources, activeSourceId],
  );

  const sourceLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of sources) {
      map.set(String(row.id), String(row.name || row.code || row.id));
    }
    return map;
  }, [sources]);

  const categoryRows = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of options.categories) {
      map.set(String(row.id), row);
    }
    return map;
  }, [options.categories]);

  const channelRows = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of options.channels) {
      map.set(String(row.id), row);
    }
    return map;
  }, [options.channels]);

  const channelsByTarget = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of options.bindings) {
      const key = String(row.messageTargetId);
      const list = map.get(key) ?? [];
      list.push(String(row.channelId));
      map.set(key, list);
    }
    return map;
  }, [options.bindings]);

  const targetCountByMessage = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of options.targets) {
      const key = String(row.messageId);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [options.targets]);

  /**
   * 目标类别的默认渠道：消息目标没指定渠道时，投递就按该类别默认渠道集里的全部绑定走。
   * 默认渠道集里的每一条都是默认渠道，可多条；一条绑定都没有就是该类别没有默认渠道。
   */
  const categoryDefaultsOf = useCallback(
    (categoryId: string): string[] => {
      if (!categoryId) return [];
      const defaults = options.categoryChannels
        .filter((row) => String(row.targetCategoryId) === categoryId)
        .map((row) => String(row.channelId));
      return [...new Set(defaults)].filter((id) => channelRows.has(id));
    },
    [options.categoryChannels, channelRows],
  );

  const visibleMessages = useMemo(
    () =>
      filterMessageList(options.messages, {
        sourceId: activeSourceId,
        categoryId: activeMessageCategoryId,
        eventGroupId: activeEventGroupId,
        keyword,
      }),
    [options.messages, activeSourceId, activeMessageCategoryId, activeEventGroupId, keyword],
  );

  /** 切换来源页签：选中的事件分组不属于新来源时清空（未分组对所有来源都有效） */
  const changeSource = (nextSourceId: string) => {
    setActiveSourceId(nextSourceId);
    setActiveEventGroupId((current) => reconcileEventGroupFilter(current, eventGroups, nextSourceId));
  };

  /** 事件分组被删除后，旧的筛选值失效则回到「全部分组」 */
  useEffect(() => {
    if (!activeEventGroupId || activeEventGroupId === UNGROUPED_EVENT_GROUP) return;
    if (eventGroups.length === 0 || eventGroupRows.has(activeEventGroupId)) return;
    setActiveEventGroupId('');
  }, [activeEventGroupId, eventGroupRows, eventGroups.length]);

  const selectedIdSet = useMemo(() => new Set(selectedMessageIds), [selectedMessageIds]);
  const selectedMessages = useMemo(
    () =>
      selectedMessageIds
        .map((id) => messageRows.get(id))
        .filter((row): row is Row => Boolean(row)),
    [selectedMessageIds, messageRows],
  );

  const visibleSelectedCount = visibleMessages.reduce(
    (count, row) => count + (selectedIdSet.has(String(row.id)) ? 1 : 0),
    0,
  );
  const allVisibleSelected =
    visibleMessages.length > 0 && visibleSelectedCount === visibleMessages.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < visibleMessages.length;

  /** 列数据库值筛选在当前选中消息范围内取目标类别；与列表的 message_id 范围同口径 */
  const loadColumnValues = useMemo(
    () => columnValuesLoader('/msg/message-target', messageScopeParams(selectedMessageIds)),
    [selectedMessageIds],
  );

  // 右栏表格状态：列筛选、排序、已选目标行（跨页保留）
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({});
  const [sorts, setSorts] = useState<SpecSort[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const selectedRowsRef = useRef<Map<string, Row>>(new Map());
  const columnsRef = useRef<SpecColumn<Row>[]>([]);

  const fetchTargets = useCallback(
    (params: PageQuery) => targetSearchApi.page(params),
    [],
  );
  const {
    data,
    loading,
    error,
    pageNum,
    pageSize,
    search: searchTargets,
    reload: reloadTargets,
    setPageNum,
    setPageSize,
  } = usePagedQuery<Row>(
    fetchTargets,
    // 单消息模式：首屏就按当前消息过滤，避免先拉一次全量再被覆盖
    fixedMessageId ? messageScopeParams([fixedMessageId]) : {},
    10,
    'msg-message-targets-by-scope',
    {
      enabled: selectedMessageIds.length > 0,
      keepPrevious: false,
    },
  );

  const clearTargetSelection = useCallback(() => {
    setSelectedKeys([]);
    selectedRowsRef.current.clear();
  }, []);

  /** 用当前选中消息 + 列筛选 + 排序拼 search/page 查询并发起检索 */
  const runTargetQuery = useCallback(
    (messageIds: string[], filters: ColumnFilterValues, nextSorts: SpecSort[]) => {
      if (messageIds.length === 0) return;
      searchTargets({
        ...messageScopeParams(messageIds),
        _orderBy: orderByParam(nextSorts, 'update_ms:desc'),
        ...specColumnFilterParams(columnsRef.current, filters),
      });
    },
    [searchTargets],
  );

  const setMessageSelection = useCallback(
    (next: string[]) => {
      setSelectedMessageIds(next);
      clearTargetSelection();
      runTargetQuery(next, columnFilters, sorts);
    },
    [clearTargetSelection, columnFilters, runTargetQuery, sorts],
  );

  /** 单消息模式切换到另一条消息（同路由不同 id）：把查询范围换到新消息 */
  const lastFixedMessageId = useRef(fixedMessageId);
  useEffect(() => {
    if (!fixedMessageId || lastFixedMessageId.current === fixedMessageId) {
      return;
    }
    lastFixedMessageId.current = fixedMessageId;
    setSelectedMessageIds([fixedMessageId]);
    clearTargetSelection();
    runTargetQuery([fixedMessageId], columnFilters, sorts);
    // 只在固定消息变化时重查；列筛选/排序随用户操作各自触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedMessageId]);

  const toggleMessage = (id: string) => {
    setMessageSelection(toggleMessageSelection(selectedMessageIds, id));
  };

  const toggleVisibleMessages = (checked: boolean) => {
    const visibleIdSet = new Set(visibleMessages.map((row) => String(row.id)));
    const next = checked
      ? Array.from(new Set([...selectedMessageIds, ...visibleIdSet]))
      : selectedMessageIds.filter((id) => !visibleIdSet.has(id));
    setMessageSelection(next);
  };

  const handleColumnFiltersChange = (next: ColumnFilterValues) => {
    setColumnFilters(next);
    clearTargetSelection();
    runTargetQuery(selectedMessageIds, next, sorts);
  };

  const handleSortsChange = (next: SpecSort[]) => {
    // 排序不改变筛选口径，跨页勾选保留
    setSorts(next);
    runTargetQuery(selectedMessageIds, columnFilters, next);
  };

  const resetColumnQuery = () => {
    setColumnFilters({});
    setSorts([]);
    clearTargetSelection();
    runTargetQuery(selectedMessageIds, {}, []);
  };

  /** 数据刷新后把仍在勾选里的行缓存下来（跨页 / 导出所选 / 批量复制都要用） */
  useEffect(() => {
    if (selectedKeys.length === 0) return;
    const wanted = new Set(selectedKeys);
    for (const row of data.list) {
      const id = String(row.id);
      if (wanted.has(id)) selectedRowsRef.current.set(id, row);
    }
  }, [data.list, selectedKeys]);

  const selectedTargetRows = useCallback(
    () =>
      selectedKeys
        .map((id) => selectedRowsRef.current.get(id))
        .filter((row): row is Row => Boolean(row)),
    [selectedKeys],
  );

  const channelIdsOf = useCallback(
    (row: Row) => channelsByTarget.get(String(row.id)) ?? [],
    [channelsByTarget],
  );

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [draft, setDraft] = useState<TargetDraft>(EMPTY_DRAFT);
  const [formErrors, setFormErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<Row | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);
  const [auditPassword, setAuditPassword] = useState('');
  const [auditError, setAuditError] = useState('');
  const [deleting, setDeleting] = useState(false);

  const [batchChannelOpen, setBatchChannelOpen] = useState(false);
  const [batchChannelIds, setBatchChannelIds] = useState<string[]>([]);
  const [batchChannelError, setBatchChannelError] = useState('');
  const [batchChannelSaving, setBatchChannelSaving] = useState(false);
  const [batchCopyOpen, setBatchCopyOpen] = useState(false);
  const [batchCopyMessageIds, setBatchCopyMessageIds] = useState<string[]>([]);
  const [batchCopyError, setBatchCopyError] = useState('');
  const [batchCopySaving, setBatchCopySaving] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeletePassword, setBatchDeletePassword] = useState('');
  const [batchDeleteError, setBatchDeleteError] = useState('');
  const [batchDeleting, setBatchDeleting] = useState(false);

  const draftCategory = categoryRows.get(draft.targetCategoryId);
  const draftSubjectSource = subjectSourceOf(draftCategory);
  const draftTargetKeys = splitTargetKeys(draftCategory?.targetKeys);
  const draftModes = modesForCategory(draftCategory, Boolean(draftSubjectSource));
  /** 当前类别「没指定渠道」时会走的默认渠道，表单提示与列展示共用 */
  const draftCategoryDefaults = categoryDefaultsOf(draft.targetCategoryId);
  const directory = useDirectoryOptions(draftSubjectSource, formOpen);

  const categoryOptions = useMemo(
    () =>
      [...options.categories]
        .sort((left, right) =>
          categoryLabel(left).localeCompare(categoryLabel(right)),
        )
        .map((row) => ({
          value: String(row.id),
          label: categoryLabel(row),
        })),
    [options.categories],
  );

  /**
   * 一条目标在列表里的读法：类别 + 目标 + ID。目标名从目录翻译；
   * 空目标按后端口径区分「事件标签指定」与「全部」。
   */
  const resolveTarget = useCallback(
    (row: Row): ResolvedTarget => {
      const category = categoryRows.get(String(row.targetCategoryId));
      const categoryName = category ? categoryLabel(category) : `未知类别 #${shortId(String(row.targetCategoryId))}`;
      const targetId = String(row.targetId ?? '').trim();
      const kind = subjectSourceOf(category);
      if (targetId) {
        if (kind) {
          const entry = directoryNameMaps[kind]?.get(targetId);
          if (entry) {
            return {
              mode: 'pick',
              categoryName,
              name: entry.label,
              detail: `#${targetId}`,
              disabled: entry.enabled === false,
            };
          }
          return { mode: 'pick', categoryName, name: `编号 ${targetId}`, missing: true };
        }
        return { mode: 'pick', categoryName, name: targetId, mono: true };
      }
      if (!category) {
        return { mode: 'all', categoryName, name: '未指定目标（类别已删除）', missing: true };
      }
      const targetKeys = splitTargetKeys(category.targetKeys);
      if (targetKeys.length) {
        return {
          mode: 'label',
          categoryName,
          name: `由事件标签 ${targetKeys.join(' / ')} 决定`,
        };
      }
      if (category.allowBroadcast === false) {
        return { mode: 'all', categoryName, name: '未指定目标（该类别不允许广播）', missing: true };
      }
      return { mode: 'all', categoryName, name: `全部${categoryName}` };
    },
    [categoryRows, directoryNameMaps],
  );

  const rowChannels = useCallback(
    (row: Row): ChannelItem[] => {
      const ids = channelsByTarget.get(String(row.id)) ?? [];
      return ids.map((id) => {
        const channel = channelRows.get(id);
        if (!channel) {
          return { id, name: `渠道 #${shortId(id)}`, enabled: false, missing: true };
        }
        return { id, name: channelLabel(channel), enabled: channel.enabled !== false };
      });
    },
    [channelsByTarget, channelRows],
  );

  /** 把渠道 ID 转成展示项 */
  const channelItemsOf = useCallback(
    (ids: string[]): ChannelItem[] =>
      ids.map((id) => {
        const channel = channelRows.get(id);
        if (!channel) {
          return { id, name: `渠道 #${shortId(id)}`, enabled: false, missing: true };
        }
        return { id, name: channelLabel(channel), enabled: channel.enabled !== false };
      }),
    [channelRows],
  );

  /**
   * 这条目标实际会走的渠道：显式绑定的优先；没绑定就是「没指定渠道」，
   * 投递时按目标类别的默认渠道走，这里把那份默认渠道算出来一起展示。
   */
  const effectiveChannelsOf = useCallback(
    (row: Row): { items: ChannelItem[]; inherited: boolean } => {
      const explicit = rowChannels(row);
      if (explicit.length > 0) return { items: explicit, inherited: false };
      return {
        items: channelItemsOf(categoryDefaultsOf(String(row.targetCategoryId ?? ''))),
        inherited: true,
      };
    },
    [rowChannels, channelItemsOf, categoryDefaultsOf],
  );

  const openAdd = () => {
    if (selectedMessageIds.length === 0) return;
    setEditing(null);
    setDraft({ ...EMPTY_DRAFT, messageIds: [...selectedMessageIds] });
    setFormErrors({});
    setFormOpen(true);
  };

  const openEdit = useCallback(
    (row: Row) => {
      const category = categoryRows.get(String(row.targetCategoryId));
      const parsed = parseConditions(row.matchLabels);
      if (parsed.invalid) {
        toast.info('这条目标原有的生效条件无法解析，保存前请重新填写，否则条件会被清空');
      }
      setEditing(row);
      setDraft({
        messageIds: [String(row.messageId ?? '')],
        targetCategoryId: String(row.targetCategoryId ?? ''),
        targetMode: targetModeOf(row.targetId, category),
        targetId: String(row.targetId ?? ''),
        conditions: parsed.rows,
        channelIds: channelsByTarget.get(String(row.id)) ?? [],
      });
      setFormErrors({});
      setFormOpen(true);
    },
    [categoryRows, channelsByTarget, toast],
  );

  const remove = useCallback((row: Row) => {
    setDeleteTarget(row);
    setAuditPassword('');
    setAuditError('');
  }, []);

  const columns = useMemo<SpecColumn<Row>[]>(() => {
    const categoryFilterOptions = options.categories
      .map((row) => ({ value: String(row.id), label: categoryLabel(row) }))
      .sort((left, right) => left.label.localeCompare(right.label));
    const list: SpecColumn<Row>[] = [
      {
        title: '消息',
        dataIndex: 'messageId',
        width: 172,
        render: (value: unknown) => {
          const id = String(value ?? '');
          const message = messageRows.get(id);
          const name = message ? String(message.name || message.eventCode || shortId(id)) : `消息 #${shortId(id)}`;
          const eventCode = message ? String(message.eventCode ?? '') : '';
          return (
            <span className="flex min-w-0 flex-col gap-0.5" title={eventCode || id}>
              <span className="truncate text-[12.5px] leading-4 font-medium text-ink">{name}</span>
              {eventCode ? (
                <span className="truncate font-mono text-[10.5px] leading-3 text-muted">{eventCode}</span>
              ) : null}
            </span>
          );
        },
      },
      {
        title: '目标类别',
        dataIndex: 'targetCategoryId',
        sortable: false,
        filter: { field: 'target_category_id', options: categoryFilterOptions, dbValues: true },
        render: (value: unknown) => {
          const id = String(value ?? '');
          const category = categoryRows.get(id);
          return (
            <Badge tone="accent">
              {category ? categoryLabel(category) : `未知类别 #${shortId(id)}`}
            </Badge>
          );
        },
      },
      {
        title: '目标对象',
        dataIndex: 'targetId',
        filter: { field: 'target_id', type: 'text', placeholder: '目标标识包含' },
        render: (_value: unknown, row: Row) => {
          const target = resolveTarget(row);
          if (target.mono) {
            return <span className="break-all font-mono text-[12px] text-ink">{target.name}</span>;
          }
          return (
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  'break-all text-[12.5px] font-medium',
                  target.missing ? 'text-warn' : 'text-ink',
                )}
              >
                {target.name}
              </span>
              {target.mode === 'label' ? <Badge tone="info">动态</Badge> : null}
              {target.detail ? (
                <span className="font-mono text-[11px] text-muted">{target.detail}</span>
              ) : null}
              {target.missing ? <Badge tone="warn">未找到</Badge> : null}
              {target.disabled ? <Badge tone="warn">对象已停用</Badge> : null}
            </span>
          );
        },
      },
      {
        title: '生效条件',
        dataIndex: 'matchLabels',
        width: 210,
        sortable: false,
        filter: { field: 'match_labels', type: 'text', placeholder: '条件包含' },
        render: (_value: unknown, row: Row) => {
          const parsed = parseConditions(row.matchLabels);
          if (parsed.invalid) {
            return <span className="text-[12px] text-danger">条件格式异常，请编辑后重新保存</span>;
          }
          if (parsed.rows.length === 0) {
            return <span className="text-[12px] text-muted">始终生效（不限消息标签）</span>;
          }
          return (
            <div className="flex flex-wrap gap-1">
              {parsed.rows.map((condition, conditionIndex) => (
                <ConditionChip
                  key={`${condition.key ?? ''}-${conditionIndex}`}
                  desc={describeCondition(condition, options.messages)}
                />
              ))}
            </div>
          );
        },
      },
      {
        title: '投递渠道',
        key: 'channels',
        width: 190,
        sortable: false,
        render: (_value: unknown, row: Row) => {
          const { items, inherited } = effectiveChannelsOf(row);
          if (items.length === 0) {
            return <span className="text-[12px] text-danger">未指定渠道，类别也没有默认渠道（不会投递）</span>;
          }
          return (
            <div className="flex flex-wrap items-center gap-1">
              {inherited ? (
                <span
                  className="shrink-0 rounded border border-accent/25 bg-accent-soft px-1 py-0.5 text-[11px] leading-4 text-accent-strong"
                  title="这条目标没单独指定渠道，投递时按目标类别的默认渠道走；改默认渠道集会跟着变"
                >
                  默认
                </span>
              ) : null}
              {items.slice(0, 1).map((item) => (
                <ChannelChip key={item.id} item={item} />
              ))}
              {items.length > 1 ? (
                <span
                  className="inline-flex items-center rounded-md border border-line bg-sunken px-1.5 py-0.5 text-[11px] leading-4 font-medium text-ink-soft"
                  title={`共 ${items.length} 个渠道：${items.map((item) => item.name).join('、')}`}
                >
                  +{items.length - 1}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        title: '更新时间',
        dataIndex: 'updateMs',
        width: 160,
        filter: { field: 'update_ms', type: 'datetime', precision: 'datetime' },
        render: (value: unknown) => (
          <span className="whitespace-nowrap font-mono text-[11.5px] text-muted">
            {formatMs(value as string)}
          </span>
        ),
      },
      {
        title: '操作',
        key: 'actions',
        render: (_value: unknown, row: Row) => (
          <div className="flex items-center gap-0.5 whitespace-nowrap">
            <Button variant="ghost" size="xs" onClick={() => setDetail(row)}>
              详情
            </Button>
            <Button variant="ghost" size="xs" onClick={() => openEdit(row)}>
              编辑
            </Button>
            <Button variant="ghost" size="xs" className="text-danger" onClick={() => remove(row)}>
              删除
            </Button>
          </div>
        ),
      },
    ];
    // 单消息模式（消息详情「接收目标」tab）下每行都是同一条消息，不重复展示「消息」列
    return locked ? list.filter((column) => column.dataIndex !== 'messageId') : list;
  }, [
    categoryRows,
    locked,
    messageRows,
    openEdit,
    options.categories,
    options.messages,
    remove,
    resolveTarget,
    rowChannels,
  ]);

  columnsRef.current = columns;

  const hasColumnQuery =
    sorts.length > 0 ||
    Object.keys(specColumnFilterParams(columnsRef.current, columnFilters)).length > 0;

  const describeTargetRow = useCallback(
    (row: Row) => {
      const targetId = String(row.targetId ?? '').trim();
      const category = categoryRows.get(String(row.targetCategoryId));
      const categoryName = category
        ? categoryLabel(category)
        : `未知类别 #${shortId(String(row.targetCategoryId ?? ''))}`;
      return `${messageNameOf(row.messageId)} · ${categoryName}${targetId ? ` ${targetId}` : ''}`;
    },
    [categoryRows, messageNameOf],
  );

  const openBatchChannels = () => {
    const rows = selectedTargetRows();
    setBatchChannelError('');
    setBatchChannelIds(commonChannelIds(rows.map((row) => channelIdsOf(row))));
    setBatchChannelOpen(true);
  };

  const submitBatchChannels = async () => {
    if (batchChannelSaving) return;
    const rows = selectedTargetRows();
    if (rows.length === 0) {
      setBatchChannelOpen(false);
      return;
    }
    // 清空是合法选择：等于把这些目标改回「按类别默认渠道」，不写显式绑定
    setBatchChannelSaving(true);
    try {
      const results = await Promise.allSettled(
        rows.map((row) => targetApi.modify({ id: row.id, channelIds: batchChannelIds })),
      );
      const failures = rows.flatMap((row, index) => {
        const result = results[index];
        return result.status === 'rejected'
          ? [{ key: String(row.id), label: describeTargetRow(row), reason: result.reason }]
          : [];
      });
      const okCount = rows.length - failures.length;
      if (failures.length === 0) {
        toast.success(`已修改 ${okCount} 条目标的投递渠道`);
      } else if (okCount === 0) {
        toast.error('批量修改渠道失败', <BatchFailureList items={failures} />);
      } else {
        toast.info(
          `部分修改成功：成功 ${okCount} 条，失败 ${failures.length} 条`,
          <BatchFailureList items={failures} />,
        );
      }
      setBatchChannelOpen(false);
      clearTargetSelection();
      reloadTargets();
      void reloadOptions();
    } finally {
      setBatchChannelSaving(false);
    }
  };

  const openBatchCopy = () => {
    setBatchCopyMessageIds([]);
    setBatchCopyError('');
    setBatchCopyOpen(true);
  };

  const submitBatchCopy = async () => {
    if (batchCopySaving) return;
    const rows = selectedTargetRows();
    if (rows.length === 0) {
      setBatchCopyOpen(false);
      return;
    }
    if (batchCopyMessageIds.length === 0) {
      setBatchCopyError('请至少选择一条目标消息');
      return;
    }
    // 没单独指定渠道的目标也能复制：复制过去同样是「未指定」，跟着目标类别的默认渠道走
    const existingKeys = new Set(
      options.targets.map((row) =>
        targetRuleKey(row.messageId, row.targetCategoryId, row.targetId, row.matchLabels),
      ),
    );
    const tasks: { row: Row; messageId: string }[] = [];
    let duplicateCount = 0;
    for (const row of rows) {
      for (const messageId of batchCopyMessageIds) {
        const key = targetRuleKey(messageId, row.targetCategoryId, row.targetId, row.matchLabels);
        if (existingKeys.has(key)) {
          duplicateCount += 1;
          continue;
        }
        existingKeys.add(key);
        tasks.push({ row, messageId });
      }
    }
    if (tasks.length === 0) {
      const parts: string[] = [];
      if (duplicateCount > 0) parts.push(`已存在 ${duplicateCount} 条`);
      setBatchCopyError(`没有可复制的目标${parts.length ? `（${parts.join('，')}）` : ''}`);
      return;
    }
    setBatchCopySaving(true);
    try {
      const results = await Promise.allSettled(
        tasks.map(({ row, messageId }) =>
          targetApi.add({
            messageId,
            targetCategoryId: row.targetCategoryId,
            targetId: String(row.targetId ?? ''),
            matchLabels: String(row.matchLabels ?? ''),
            channelIds: channelIdsOf(row),
          }),
        ),
      );
      const failures = tasks.flatMap(({ row, messageId }, index) => {
        const result = results[index];
        return result.status === 'rejected'
          ? [
              {
                key: `${String(row.id)}-${messageId}`,
                label: `${describeTargetRow(row)} → ${messageNameOf(messageId)}`,
                reason: result.reason,
              },
            ]
          : [];
      });
      const okCount = tasks.length - failures.length;
      const skipped: string[] = [];
      if (duplicateCount > 0) skipped.push(`已存在跳过 ${duplicateCount} 条`);
      if (failures.length === 0) {
        toast.success(`已复制 ${okCount} 条目标`, skipped.length ? skipped.join('；') : undefined);
      } else if (okCount === 0) {
        toast.error(
          '批量复制失败',
          <span className="block space-y-0.5">
            {skipped.length ? <span className="block">{skipped.join('；')}</span> : null}
            <BatchFailureList items={failures} />
          </span>,
        );
      } else {
        toast.info(
          `部分复制成功：成功 ${okCount} 条，失败 ${failures.length} 条`,
          <span className="block space-y-0.5">
            {skipped.length ? <span className="block">{skipped.join('；')}</span> : null}
            <BatchFailureList items={failures} />
          </span>,
        );
      }
      setBatchCopyOpen(false);
      clearTargetSelection();
      reloadTargets();
      void reloadOptions();
    } finally {
      setBatchCopySaving(false);
    }
  };

  const openBatchDelete = () => {
    setBatchDeletePassword('');
    setBatchDeleteError('');
    setBatchDeleteOpen(true);
  };

  const submitBatchDelete = async () => {
    if (batchDeleting) return;
    const rows = selectedTargetRows();
    if (rows.length === 0) {
      setBatchDeleteOpen(false);
      return;
    }
    if (!batchDeletePassword.trim()) {
      setBatchDeleteError('请输入审核口令');
      return;
    }
    setBatchDeleting(true);
    setBatchDeleteError('');
    try {
      try {
        await verifyAuditPassword(batchDeletePassword);
      } catch (reason) {
        setBatchDeleteError(errorMessage(reason));
        return;
      }
      const results = await Promise.allSettled(rows.map((row) => targetApi.remove(row.id)));
      const failures = rows.flatMap((row, index) => {
        const result = results[index];
        return result.status === 'rejected'
          ? [{ key: String(row.id), label: describeTargetRow(row), reason: result.reason }]
          : [];
      });
      const okCount = rows.length - failures.length;
      if (failures.length === 0) {
        toast.success(`已删除 ${okCount} 条目标`);
      } else if (okCount === 0) {
        toast.error('批量删除失败', <BatchFailureList items={failures} />);
      } else {
        toast.info(
          `部分删除成功：成功 ${okCount} 条，失败 ${failures.length} 条`,
          <BatchFailureList items={failures} />,
        );
      }
      setBatchDeleteOpen(false);
      clearTargetSelection();
      setDetail(null);
      reloadTargets();
      void reloadOptions();
    } finally {
      setBatchDeleting(false);
    }
  };

  const changeCategory = (categoryId: string) => {
    const category = categoryRows.get(categoryId);
    const mode = defaultTargetMode(category, Boolean(subjectSourceOf(category)));
    setDraft((previous) => ({
      ...previous,
      targetCategoryId: categoryId,
      targetMode: mode,
      targetId: '',
      // 换类别不预填渠道：没单独指定就是「未指定」，投递按该类别的默认渠道走
      channelIds: [],
    }));
    setFormErrors({});
  };

  const changeMode = (mode: TargetMode) => {
    setDraft((previous) => ({
      ...previous,
      targetMode: mode,
      targetId: mode === 'pick' ? previous.targetId : '',
    }));
    setFormErrors((previous) => ({ ...previous, target: undefined }));
  };

  const changeTargetId = (value: string) => {
    setDraft((previous) => ({ ...previous, targetId: value }));
    setFormErrors((previous) => ({ ...previous, target: undefined }));
  };

  const changeChannels = (channelIds: string[]) => {
    setDraft((previous) => ({ ...previous, channelIds }));
    setFormErrors((previous) => ({ ...previous, channels: undefined }));
  };

  const changeMessageIds = (messageIds: string[]) => {
    setDraft((previous) => ({
      ...previous,
      messageIds: editing ? messageIds.slice(0, 1) : messageIds,
    }));
    setFormErrors((previous) => ({ ...previous, messages: undefined }));
  };

  const changeCondition = (index: number, patch: Partial<ConditionRow>) => {
    setDraft((previous) => ({
      ...previous,
      conditions: previous.conditions.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row,
      ),
    }));
    setFormErrors((previous) => ({ ...previous, conditions: undefined }));
  };

  const addCondition = () => {
    setDraft((previous) => ({
      ...previous,
      conditions: [...previous.conditions, { key: '', value: '' }],
    }));
  };

  const removeCondition = (index: number) => {
    setDraft((previous) => ({
      ...previous,
      conditions: previous.conditions.filter((_, rowIndex) => rowIndex !== index),
    }));
    setFormErrors((previous) => ({ ...previous, conditions: undefined }));
  };

  const submit = async () => {
    if (saving) return;
    const nextErrors: FormErrors = {};
    // 单消息模式：所属消息固定为当前消息，不接受表单里的旧值
    const messageIds = fixedMessageId ? [fixedMessageId] : draft.messageIds;
    if (messageIds.length === 0) {
      nextErrors.messages = editing ? '请选择所属消息' : '请至少选择一条所属消息';
    }
    if (!draft.targetCategoryId) {
      nextErrors.category = '请选择目标类别';
    } else if (!draftCategory) {
      nextErrors.category = '所选目标类别已不存在，请重新选择';
    } else if (!draftModes.some((option) => option.value === draft.targetMode)) {
      nextErrors.category = '当前目标类别不支持这种接收方式，请重新选择';
    }
    if (draft.targetMode === 'pick' && !draft.targetId.trim()) {
      nextErrors.target = draftSubjectSource ? '请选择具体对象' : '请填写目标标识';
    }
    // 渠道可以留空：留空表示这条目标不单独指定渠道，投递按目标类别的默认渠道走
    const built = buildMatchLabels(draft.conditions);
    if (!built.ok) {
      nextErrors.conditions = built.error;
    }
    setFormErrors(nextErrors);
    if (!built.ok || Object.values(nextErrors).some(Boolean)) return;

    const base: Record<string, unknown> = {
      targetCategoryId: draft.targetCategoryId,
      targetId: draft.targetMode === 'pick' ? draft.targetId.trim() : '',
      matchLabels: built.matchLabels,
      channelIds: draft.channelIds,
    };
    setSaving(true);
    try {
      if (editing) {
        await targetApi.modify({
          ...base,
          id: editing.id,
          messageId: messageIds[0],
        });
        toast.success('修改成功');
      } else {
        const results = await Promise.allSettled(
          messageIds.map((messageId) => targetApi.add({ ...base, messageId })),
        );
        const failures = messageIds.flatMap((messageId, index) => {
          const result = results[index];
          return result.status === 'rejected'
            ? [
                {
                  key: messageId,
                  label: messageNameOf(messageId),
                  reason: result.reason,
                },
              ]
            : [];
        });
        const okCount = messageIds.length - failures.length;
        if (failures.length === 0) {
          toast.success('新增成功', `已为 ${okCount} 条消息新增该目标`);
        } else if (okCount === 0) {
          toast.error('新增失败', <BatchFailureList items={failures} />);
        } else {
          toast.info(
            `部分新增成功：成功 ${okCount} 条，失败 ${failures.length} 条`,
            <BatchFailureList items={failures} />,
          );
        }
      }
      setFormOpen(false);
      setDetail(null);
      await reloadOptions();
      reloadTargets();
    } catch (reason) {
      toast.error(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || !auditPassword.trim()) return;
    setDeleting(true);
    setAuditError('');
    try {
      await verifyAuditPassword(auditPassword);
      await targetApi.remove(deleteTarget.id);
      toast.success('删除成功');
      setDeleteTarget(null);
      setDetail(null);
      setAuditPassword('');
      await reloadOptions();
      reloadTargets();
    } catch (reason) {
      setAuditError(errorMessage(reason));
    } finally {
      setDeleting(false);
    }
  };

  const detailCategory = detail ? categoryRows.get(String(detail.targetCategoryId)) : undefined;
  const detailResolved = detail ? resolveTarget(detail) : undefined;
  const detailConditions = detail ? parseConditions(detail.matchLabels) : undefined;
  const detailChannels = detail ? effectiveChannelsOf(detail) : { items: [], inherited: false };

  const batchBar =
    selectedKeys.length > 0 ? (
      <div className="mr-1 flex min-w-0 flex-wrap items-center gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1 rounded-md border border-accent/30 bg-accent-soft px-2 py-0.5 text-[12px] text-accent-strong">
          <span className="whitespace-nowrap">
            已选 <b className="tnum">{selectedKeys.length}</b> 条
          </span>
          <Button size="xs" variant="ghost" onClick={openBatchChannels}>
            改渠道
          </Button>
          <Button size="xs" variant="ghost" onClick={openBatchCopy}>
            复制到消息
          </Button>
          <Button size="xs" variant="ghost" className="text-danger" onClick={openBatchDelete}>
            删除
          </Button>
          <button
            type="button"
            onClick={clearTargetSelection}
            className="rounded px-1 text-[12px] text-muted transition-colors hover:bg-surface hover:text-ink"
            title="清空已选"
          >
            清空
          </button>
        </div>
      </div>
    ) : undefined;

  /** 右栏：接收目标面板（固定消息模式与主从模式共用同一份） */
  const rightPane = (
          <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface">
            {selectedMessageIds.length > 0 ? (
              <>
                <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[15px] font-semibold text-ink">接收目标</h2>
                      {locked ? null : (
                        <Badge tone="neutral">已选 {selectedMessageIds.length} 条消息</Badge>
                      )}
                    </div>
                    {locked ? null : (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {selectedMessages.slice(0, 6).map((message) => {
                        const id = String(message.id);
                        const name = messageNameOf(id);
                        const code = String(message.eventCode ?? '');
                        return (
                          <span
                            key={id}
                            title={code ? `${name}（${code}）` : name}
                            className="inline-flex max-w-[240px] items-center gap-1 rounded-full border border-line bg-sunken py-0.5 pl-2 pr-1 text-[11.5px] text-ink-soft"
                          >
                            <span className="truncate">{name}</span>
                            <button
                              type="button"
                              aria-label={`取消选择 ${name}`}
                              title="从已选消息中移除"
                              onClick={() => toggleMessage(id)}
                              className="grid size-4 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-surface hover:text-ink"
                            >
                              <X className="size-3" />
                            </button>
                          </span>
                        );
                      })}
                      {selectedMessages.length > 6 ? (
                        <span
                          className="text-[11.5px] text-muted"
                          title={selectedMessages
                            .slice(6)
                            .map((message) => messageNameOf(message.id))
                            .join('、')}
                        >
                          其余 {selectedMessages.length - 6} 条
                        </span>
                      ) : null}
                    </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Plus className="size-3.5" />}
                      onClick={openAdd}
                    >
                      新增目标
                    </Button>
                  </div>
                </div>
                <div className="flex min-h-0 flex-1 flex-col px-4 pb-4 pt-3">
                  <SpecTable<Row>
                    pageKey="msg-message-targets"
                    importConfig={messageTargetImportConfig}
                    rowKey="id"
                    columns={columns}
                    dataSource={data.list}
                    loading={loading}
                    onReload={reloadTargets}
                    refreshing={loading}
                    sorts={sorts}
                    onSortsChange={handleSortsChange}
                    columnFilters={columnFilters}
                    onColumnFiltersChange={handleColumnFiltersChange}
                    loadColumnValues={loadColumnValues}
                    toolbarLeft={
                      <ResetFiltersButton
                        onReset={resetColumnQuery}
                        disabled={!hasColumnQuery}
                        label="重置列筛选与排序"
                      />
                    }
                    toolbarRight={batchBar}
                    selectedRows={selectedKeys.length > 0 ? selectedTargetRows() : undefined}
                    rowSelection={{
                      type: 'checkbox',
                      selectedRowKeys: selectedKeys,
                      onChange: (keys, rows) => {
                        const nextKeys = keys.map(String);
                        const nextSet = new Set(nextKeys);
                        for (const row of rows) {
                          const id = String(row.id);
                          if (nextSet.has(id)) selectedRowsRef.current.set(id, row);
                        }
                        for (const key of Array.from(selectedRowsRef.current.keys())) {
                          if (!nextSet.has(key)) selectedRowsRef.current.delete(key);
                        }
                        setSelectedKeys(nextKeys);
                      },
                    }}
                    pagination={{
                      current: pageNum,
                      pageSize,
                      total: data.total,
                      showSizeChanger: true,
                      showTotal: (total) => `共 ${total} 条`,
                      onChange: (page, size) => {
                        if (size !== pageSize) {
                          setPageSize(size);
                          return;
                        }
                        setPageNum(page);
                      },
                    }}
                    minWidth={1080}
                    locale={{
                      emptyText: error ? (
                        <ErrorBlock error={error} onRetry={reloadTargets} title="消息目标读取失败" />
                      ) : (
                        <EmptyState
                          title="所选消息还没有配置接收目标"
                          description="没有目标时，这些消息不会投递给任何人。点击右上角「新增目标」开始配置。"
                        />
                      ),
                    }}
                  />
                </div>
              </>
            ) : (
              <div className="flex h-full items-center justify-center p-6">
                <EmptyState
                  title={
                    optionsLoading
                      ? '正在加载消息…'
                      : visibleMessages.length === 0
                        ? '没有匹配的消息'
                        : '请先在左侧选择消息'
                  }
                  description={
                    optionsLoading
                      ? undefined
                      : visibleMessages.length === 0
                        ? '调整左侧来源页签、消息分类、事件分组或搜索关键字后再试。'
                        : '勾选一条或多条消息，右侧会汇总显示这些消息配置的接收目标；未选择消息时不展示目标列表。'
                  }
                />
              </div>
            )}
          </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {locked ? (
        <>
          {options.failed ? (
            <div className="shrink-0 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[12px] text-warn">
              部分选项加载失败，消息/类别/渠道可能显示不全；点击右栏刷新或稍后重新进入。
            </div>
          ) : null}
          <div className="min-h-0 flex-1">{rightPane}</div>
        </>
      ) : (
        <>
          <div className="shrink-0">
            <SourceTabs sources={sources} value={activeSourceId} onChange={changeSource} />
          </div>

          {options.failed ? (
            <div className="shrink-0 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[12px] text-warn">
              部分选项加载失败，消息/类别/渠道可能显示不全；点击右栏刷新或稍后重新进入。
            </div>
          ) : null}

          <SplitPane
        storageKey="msg.message-target.list-width"
        initial={300}
        min={220}
        max={520}
        label="调整消息列表宽度"
        className="min-h-0 flex-1"
        first={
          <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface">
            <div className="flex shrink-0 items-baseline justify-between gap-2 px-3 pt-3">
              <span className="text-[13px] font-medium text-ink">消息</span>
              <span className="text-[11.5px] text-muted">
                {optionsLoading ? '加载中…' : `共 ${visibleMessages.length} 条`}
              </span>
            </div>
            <div className="shrink-0 px-3 py-2">
              <SearchInput
                value={searchText}
                onChange={setSearchText}
                onEnter={(value) => setKeyword(value ?? searchText)}
                onEscape={() => {
                  setSearchText('');
                  setKeyword('');
                }}
                placeholder="搜索消息名称或事件编码"
                ariaLabel="搜索消息名称或事件编码"
              />
            </div>
            <div className="flex shrink-0 items-center gap-2 px-3 pb-2">
              <span className="shrink-0 text-[11.5px] text-muted">消息分类</span>
              <Select
                value={activeMessageCategoryId || undefined}
                onChange={(value) => setActiveMessageCategoryId(String(value ?? ''))}
                options={messageCategoryOptions}
                placeholder="全部分类"
                aria-label="按消息分类过滤"
                className="h-8 min-w-0 flex-1 text-[12px]"
              />
            </div>
            {eventGroups.length > 0 ? (
              <div className="flex shrink-0 items-center gap-2 px-3 pb-2">
                <span className="shrink-0 text-[11.5px] text-muted">事件分组</span>
                <Select
                  value={activeEventGroupId || undefined}
                  onChange={(value) => setActiveEventGroupId(String(value ?? ''))}
                  options={eventGroupOptions}
                  placeholder="全部分组"
                  aria-label="按事件分组过滤"
                  className="h-8 min-w-0 flex-1 text-[12px]"
                />
              </div>
            ) : null}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 pb-2.5 text-[11.5px] text-muted">
              {visibleMessages.length > 0 ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    ref={(node) => {
                      if (node) node.indeterminate = someVisibleSelected && !allVisibleSelected;
                    }}
                    onChange={(event) => toggleVisibleMessages(event.target.checked)}
                    className="size-3.5 shrink-0 accent-[var(--color-accent)]"
                  />
                  全选当前 {visibleMessages.length} 条
                </label>
              ) : (
                <span>—</span>
              )}
              {selectedMessageIds.length > 0 ? (
                <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                  已选 <b className="tnum text-accent-strong">{selectedMessageIds.length}</b> 条
                  <button
                    type="button"
                    onClick={() => setMessageSelection([])}
                    className="rounded px-1 transition-colors hover:bg-sunken hover:text-ink"
                    title="清空已选消息"
                  >
                    清空
                  </button>
                </span>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 pt-1">
              {optionsLoading ? (
                <LoadingBlock label="加载消息…" />
              ) : visibleMessages.length === 0 ? (
                <p className="px-2 py-8 text-center text-[12px] text-muted">没有匹配的消息</p>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {visibleMessages.map((message) => {
                    const id = String(message.id);
                    const active = selectedIdSet.has(id);
                    const count = targetCountByMessage.get(id) ?? 0;
                    const sourceName = sourceLabels.get(String(message.eventSourceId));
                    const messageName = String(message.name || message.eventCode || shortId(id));
                    const eventCode = String(message.eventCode ?? '');
                    const messageCategory = messageCategoryRows.get(String(message.categoryId ?? ''));
                    const categoryName = messageCategory ? messageCategoryLabel(messageCategory) : '';
                    const messageGroup = message.eventGroupId
                      ? eventGroupRows.get(String(message.eventGroupId))
                      : undefined;
                    const groupName = eventGroupLabel(messageGroup);
                    const rowTitle = [messageName, categoryName, groupName, eventCode]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <label
                        key={id}
                        title={rowTitle}
                        className={cn(
                          'flex w-full cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 transition-colors',
                          active
                            ? 'border-accent/30 bg-accent-soft'
                            : 'border-transparent hover:bg-sunken',
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={active}
                          onChange={() => toggleMessage(id)}
                          className="mt-0.5 size-3.5 shrink-0 accent-[var(--color-accent)]"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-2">
                            <span
                              className={cn(
                                'truncate text-[12.5px] font-medium',
                                active ? 'text-accent-strong' : 'text-ink',
                              )}
                            >
                              {messageName}
                            </span>
                            <span
                              className={cn(
                                'shrink-0 text-[11px]',
                                count > 0 ? 'text-muted' : 'text-warn',
                              )}
                            >
                              {count > 0 ? `${count} 个目标` : '未配置'}
                            </span>
                          </span>
                          <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                            {categoryName ? (
                              <span
                                className="inline-flex shrink-0 items-center gap-1 rounded bg-sunken px-1 py-0.5 text-[10.5px] leading-none text-ink-soft"
                                title={`消息分类：${categoryName}`}
                              >
                                <span
                                  className={cn(
                                    'size-1.5 shrink-0 rounded-full',
                                    MESSAGE_CATEGORY_DOT_CLASS[messageCategoryTone(messageCategory?.code)],
                                  )}
                                  aria-hidden
                                />
                                {categoryName}
                              </span>
                            ) : null}
                            {groupName ? (
                              <span
                                className="max-w-[110px] shrink-0 truncate rounded bg-sunken px-1 py-0.5 text-[10.5px] leading-none text-ink-soft"
                                title={`事件分组：${groupName}`}
                              >
                                {groupName}
                              </span>
                            ) : null}
                            {!activeSourceId && sourceName ? (
                              <span className="shrink-0 rounded bg-sunken px-1 py-0.5 text-[10.5px] leading-none text-muted">
                                {sourceName}
                              </span>
                            ) : null}
                            <span className="truncate font-mono text-[10.5px] leading-none text-muted">
                              {eventCode}
                            </span>
                            {message.enabled === false ? (
                              <span className="shrink-0 text-[10.5px] leading-none text-warn">
                                已停用
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        }
        second={rightPane}
          />
        </>
      )}

      <Modal
        open={formOpen}
        title={editing ? '编辑消息目标' : '新增消息目标'}
        onCancel={() => setFormOpen(false)}
        onOk={() => void submit()}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        width={760}
        destroyOnHidden
      >
        <div className="flex flex-col gap-4">
          <Field label="所属消息" required error={formErrors.messages}>
            {locked ? (
              <div className="rounded-md border border-line bg-sunken px-2.5 py-1.5 text-[12.5px] text-ink">
                {messageNameOf(fixedMessageId ?? '')}
                <span className="ml-1 font-mono text-[11px] text-muted">
                  {String(messageRows.get(String(fixedMessageId))?.eventCode ?? '')}
                </span>
              </div>
            ) : (
              <MessagePicker
                messages={options.messages}
                value={draft.messageIds}
                onChange={changeMessageIds}
                multiple={!editing}
              />
            )}
            <p className="mt-1 text-[11.5px] leading-4 text-muted">
              {locked
                ? editing
                  ? '所属消息固定为当前消息，如需改归属请到「消息目标」页操作。'
                  : '新增的目标只属于当前消息。'
                : editing
                  ? '可把这条目标改归属到另一条消息。'
                  : '可多选；保存后会为每条选中的消息各新增一条相同配置的目标，已存在相同目标的消息会新增失败并提示。'}
            </p>
          </Field>

          <Field label="目标类别" required error={formErrors.category}>
            <Select
              value={draft.targetCategoryId || undefined}
              onChange={(value) => changeCategory(String(value ?? ''))}
              options={categoryOptions}
              placeholder="请选择接收对象的类别"
              allowClear
            />
            {draftCategory ? (
              <p className="mt-1 text-[11.5px] leading-4 text-muted">
                {draftSubjectSource
                  ? '可选「指定对象」从平台目录里挑具体的一个用户、角色或组织；也可按该类别支持的动态方式接收。'
                  : draftTargetKeys.length
                    ? `该类别可从事件标签读取目标标识（${draftTargetKeys.join('、')}）；也可单独指定一个具体标识。`
                    : draftModes.some((option) => option.value === 'all')
                      ? `未指定具体标识时，默认发给全部${categoryLabel(draftCategory)}。`
                      : '请填写具体的目标标识。'}
              </p>
            ) : null}
          </Field>

          {draftCategory ? (
            <>
              <Field label="接收范围" required error={formErrors.target}>
                <OptionButtons<TargetMode>
                  options={draftModes}
                  value={draft.targetMode}
                  onChange={changeMode}
                  ariaLabel="接收范围"
                />

                {draft.targetMode === 'pick' ? (
                  <div className="mt-2">
                    {draftSubjectSource ? (
                      directory.error ? (
                        <>
                          <Input
                            value={draft.targetId}
                            onChange={(event) => changeTargetId(event.target.value)}
                            maxLength={64}
                            placeholder="目录加载失败，请手工填写目标 ID"
                            allowClear
                          />
                          <p className="mt-1 text-[11.5px] leading-4 text-warn">
                            目录读取失败：{directory.error.message}
                          </p>
                        </>
                      ) : (
                        <>
                          <DirectoryPicker
                            value={draft.targetId}
                            onChange={changeTargetId}
                            bundle={directory.bundle}
                            kind={draftSubjectSource}
                            loading={directory.loading}
                            title="选择目标对象"
                            placeholder="请选择目标对象"
                            nameLabel="目标"
                            emptyText="目录里还没有可选对象"
                          />
                          {draft.targetId &&
                          !directory.loading &&
                          !directory.bundle.entries.some((entry) => entry.id === draft.targetId) ? (
                            <p className="mt-1 text-[11.5px] leading-4 text-warn">
                              当前保存的编号 {draft.targetId} 不在目录中（可能已删除或停用），可重新选择。
                            </p>
                          ) : null}
                        </>
                      )
                    ) : (
                      <Input
                        value={draft.targetId}
                        onChange={(event) => changeTargetId(event.target.value)}
                        maxLength={100}
                        placeholder={`请输入${categoryLabel(draftCategory)}的标识`}
                        allowClear
                      />
                    )}
                  </div>
                ) : null}

                {draft.targetMode === 'label' ? (
                  <div className="mt-2 rounded-lg border border-line bg-sunken px-3 py-2 text-[12px] leading-5 text-ink-soft">
                    发送时从消息标签读取目标标识：
                    <span className="font-mono text-ink">{draftTargetKeys.join('、')}</span>
                    。按顺序取第一个有值的标签，标签值里可用逗号分隔多个目标；一个都没带时这条目标不会投递。
                  </div>
                ) : null}

                {draft.targetMode === 'all' ? (
                  <div className="mt-2 rounded-lg border border-line bg-sunken px-3 py-2 text-[12px] leading-5 text-ink-soft">
                    发给全部{categoryLabel(draftCategory)}，包括后续新增或动态接入的目标。
                  </div>
                ) : null}
              </Field>

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-ink-soft">生效条件（选填）</span>
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<Plus className="size-3" />}
                    onClick={addCondition}
                  >
                    添加条件
                  </Button>
                </div>
                <p className="text-[11.5px] leading-4 text-muted">
                  不配条件表示这条消息每次触发都会发给这个目标；配了条件后，消息标签与内置字段要同时满足全部条件才生效。内置字段：事件编码 eventCode、通知场景 noticeType（timeoutUnconfirmed 超时未确认催办 / timeoutUnhandled 超时未处理催办）、催办级次 noticeSeq；带通知场景的催办消息只投给显式配置了「通知场景」条件且命中的目标。
                </p>
                {draft.conditions.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-line px-3 py-2 text-[12px] text-muted">
                    始终生效（无条件）
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {draft.conditions.map((row, index) => (
                      <div key={index} className="flex flex-wrap items-start gap-2">
                        <AutoComplete
                          value={String(row.key ?? '')}
                          onChange={(value) => changeCondition(index, { key: value })}
                          placeholder="条件字段，如 noticeType"
                          options={CONDITION_KEY_OPTIONS}
                          style={{ width: 220 }}
                        />
                        <AutoComplete
                          value={String(row.value ?? '')}
                          onChange={(value) => changeCondition(index, { value })}
                          placeholder={conditionValuePlaceholder(row.key)}
                          options={conditionValueOptions(String(row.key ?? ''), options.messages)}
                          style={{ flex: '1 1 240px', minWidth: 220 }}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-danger"
                          onClick={() => removeCondition(index)}
                        >
                          删除
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                {formErrors.conditions ? (
                  <p className="text-[12px] leading-4 text-danger">{formErrors.conditions}</p>
                ) : null}
              </div>

              <Field label="投递渠道" error={formErrors.channels}>
                <ChannelPicker
                  channels={options.channels}
                  value={draft.channelIds}
                  onChange={changeChannels}
                />
                <p className="mt-1 text-[11.5px] leading-4 text-muted">
                  {draft.channelIds.length === 0
                    ? draftCategoryDefaults.length > 0
                      ? `可多选；留空表示这条目标不单独指定渠道，投递时按目标类别的默认渠道走（${draftCategoryDefaults
                          .map((id) => {
                            const channel = channelRows.get(id);
                            return channel ? channelLabel(channel) : `渠道 #${shortId(id)}`;
                          })
                          .join(' / ')}）。`
                      : '可多选；留空表示这条目标不单独指定渠道，但该目标类别还没有配置默认渠道，留空将不会产生投递任务。'
                    : '可多选；勾了就只走勾选的渠道，不再叠加目标类别的默认渠道。清空则改回「按类别默认渠道」。'}
                </p>
              </Field>
            </>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title="删除消息目标？"
        onCancel={() => setDeleteTarget(null)}
        onOk={confirmDelete}
        okText="确认删除"
        cancelText="取消"
        confirmLoading={deleting}
        width={520}
      >
        <div className="space-y-3">
          <p className="rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            该目标的渠道绑定会一起删除，消息本身不受影响。删除需要审核口令。
          </p>
          <AuditPasswordField
            value={auditPassword}
            onChange={setAuditPassword}
            error={auditError || undefined}
            disabled={deleting}
          />
        </div>
      </Modal>

      <Modal
        open={batchChannelOpen}
        title="批量修改投递渠道"
        onCancel={() => setBatchChannelOpen(false)}
        onOk={() => void submitBatchChannels()}
        okText="确认修改"
        cancelText="取消"
        confirmLoading={batchChannelSaving}
        width={600}
      >
        <div className="flex flex-col gap-3">
          <p className="rounded-lg border border-line bg-sunken px-3 py-2 text-[12px] leading-5 text-ink-soft">
            将把所选 {selectedKeys.length} 条目标的投递渠道统一覆盖为下面勾选的渠道；原有渠道绑定会被替换。一条都不勾表示改回「不单独指定渠道」，这些目标改按各自目标类别的默认渠道投递。
          </p>
          <Field label="投递渠道" error={batchChannelError || undefined}>
            <ChannelPicker
              channels={options.channels}
              value={batchChannelIds}
              onChange={(next) => {
                setBatchChannelIds(next);
                setBatchChannelError('');
              }}
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={batchCopyOpen}
        title="复制目标到其他消息"
        onCancel={() => setBatchCopyOpen(false)}
        onOk={() => void submitBatchCopy()}
        okText="确认复制"
        cancelText="取消"
        confirmLoading={batchCopySaving}
        width={640}
      >
        <div className="flex flex-col gap-3">
          <p className="rounded-lg border border-line bg-sunken px-3 py-2 text-[12px] leading-5 text-ink-soft">
            将把所选的 {selectedKeys.length} 条目标（含目标对象、生效条件与投递渠道）复制到下面勾选的消息；同一条消息下已存在相同目标时会跳过。
          </p>
          <Field label="目标消息" required error={batchCopyError || undefined}>
            <MessagePicker
              messages={options.messages}
              value={batchCopyMessageIds}
              onChange={(next) => {
                setBatchCopyMessageIds(next);
                setBatchCopyError('');
              }}
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={batchDeleteOpen}
        title="批量删除消息目标？"
        onCancel={() => setBatchDeleteOpen(false)}
        onOk={() => void submitBatchDelete()}
        okText="确认删除"
        cancelText="取消"
        confirmLoading={batchDeleting}
        width={520}
        okButtonProps={{ danger: true }}
      >
        <div className="space-y-3">
          <p className="rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            将删除所选的 {selectedKeys.length} 条目标及其渠道绑定，消息本身不受影响。删除需要审核口令。
          </p>
          <AuditPasswordField
            value={batchDeletePassword}
            onChange={setBatchDeletePassword}
            error={batchDeleteError || undefined}
            disabled={batchDeleting}
          />
        </div>
      </Modal>

      <Drawer
        open={Boolean(detail)}
        title="消息目标详情"
        width={520}
        onClose={() => setDetail(null)}
      >
        {detail && detailResolved && detailConditions ? (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="所属消息">
              <div className="flex flex-col gap-0.5">
                <span>{messageLabels.get(String(detail.messageId)) ?? shortId(String(detail.messageId))}</span>
                <span className="font-mono text-[11px] text-muted">
                  {String(
                    options.messages.find((message) => String(message.id) === String(detail.messageId))
                      ?.eventCode ?? '',
                  )}
                </span>
              </div>
            </Descriptions.Item>
            <Descriptions.Item label="目标对象">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="accent">
                  {detailCategory ? categoryLabel(detailCategory) : detailResolved.categoryName}
                </Badge>
                <span>{detailResolved.name}</span>
                {detailResolved.detail ? (
                  <span className="font-mono text-[11px] text-muted">{detailResolved.detail}</span>
                ) : null}
              </div>
            </Descriptions.Item>
            <Descriptions.Item label="生效条件">
              {detailConditions.invalid ? (
                <span className="text-danger">条件格式异常</span>
              ) : detailConditions.rows.length === 0 ? (
                '始终生效（不限消息标签）'
              ) : (
                <div className="flex flex-wrap gap-1">
                  {detailConditions.rows.map((condition, index) => (
                    <ConditionChip
                      key={`${condition.key ?? ''}-${index}`}
                      desc={describeCondition(condition, options.messages)}
                    />
                  ))}
                </div>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="投递渠道">
              {detailChannels.items.length === 0 ? (
                <span className="text-danger">未指定渠道，类别也没有默认渠道（不会投递）</span>
              ) : (
                <div className="flex flex-wrap items-center gap-1">
                  {detailChannels.inherited ? (
                    <span
                      className="shrink-0 rounded border border-accent/25 bg-accent-soft px-1 py-0.5 text-[11px] leading-4 text-accent-strong"
                      title="这条目标没单独指定渠道，投递时按目标类别的默认渠道走"
                    >
                      默认
                    </span>
                  ) : null}
                  {detailChannels.items.map((item) => (
                    <ChannelChip key={item.id} item={item} />
                  ))}
                </div>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="创建时间">
              <span className="font-mono">{formatMs(detail.createMs as string)}</span>
            </Descriptions.Item>
            <Descriptions.Item label="更新时间">
              <span className="font-mono">{formatMs(detail.updateMs as string)}</span>
            </Descriptions.Item>
            <Descriptions.Item label="记录 ID">
              <span className="font-mono text-[11px]">{String(detail.id)}</span>
            </Descriptions.Item>
          </Descriptions>
        ) : null}
      </Drawer>
    </div>
  );
}