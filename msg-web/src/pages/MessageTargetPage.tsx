/**
 * # 消息目标（消息优先的主从结构）
 *
 * 旧页把「消息目标的 41 行配置」平铺成一张表，问题不在列多，而在概念被压扁了：
 * 同一行同时承载「发给谁 / 何时发 / 走哪些渠道」，而「发给谁」的三种语义
 * （指定对象、由事件标签决定、全部）只靠 target_id 是否为空隐式表达；类别配了
 * targetKeys 时，空目标实际上是「由事件标签决定」，列表却显示「全部目标」，
 * 编辑弹窗还会强制清空目标标识（把指定用户的目标悄悄改成动态目标）。
 *
 * 这里改成消息优先的两栏：
 * - 左栏先选消息（来源页签 + 关键字搜索，带该消息的目标条数）；
 * - 右栏只维护这一条消息的接收规则，按「发给谁 / 生效条件 / 投递渠道」三行读；
 * - 新增/编辑把三种语义显式做成按钮组，并修掉目录地址、目标名显示、编辑清空
 *   目标标识等问题。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PageQuery } from '@/lib/api-types';
import { Check, Eye, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';

import { useToast } from '@/components/ui/overlay';
import { AuditPasswordField, verifyAuditPassword } from '@/components/ui/audit-password';
import { AutoComplete, Descriptions, Drawer, Input, Modal, Select } from '../components/ui/compat';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  ErrorBlock,
  Field,
  LoadingBlock,
  Pagination,
  SearchInput,
} from '../components/ui/primitives';
import { OptionButtons } from '../components/ui/OptionButtons';
import { SplitPane } from '../components/ui/split-pane';
import { crudOf } from '../api/crud';
import { loadDirectory, type DirectoryEntry, type DirectoryKind } from '../api/directory';
import type { Row } from '../api/types';
import { DirectoryPicker } from '../components/picker/directory-picker';
import SourceTabs, { ALL_SOURCES } from '../components/SourceTabs';
import { usePagedQuery } from '@/lib/usePagedQuery';
import { useAsync } from '@/lib/useAsync';
import { useDirectoryOptions } from '../hooks/useDirectoryOptions';
import { useEventSources } from '../hooks/useEventSources';
import { errorMessage, formatMs, shortId } from '@/lib/format';
import { keywordMatcher } from '@/lib/keyword';
import { cn } from '@/lib/utils';
import {
  CONDITION_KEY_DEFS,
  buildMatchLabels,
  categoryLabel,
  channelLabel,
  channelTypeLabel,
  conditionValueOptions,
  conditionValuePlaceholder,
  defaultTargetMode,
  describeCondition,
  modesForCategory,
  parseConditions,
  splitTargetKeys,
  subjectSourceOf,
  targetModeOf,
  type ConditionDescription,
  type ConditionRow,
  type TargetMode,
} from './message-target-model';

/** 条件字段候选项：中文名放前面，输入 policy 也能搜到键 */
const CONDITION_KEY_OPTIONS = CONDITION_KEY_DEFS.map((definition) => ({
  value: definition.key,
  label: `${definition.label}（${definition.key}）`,
}));

const targetApi = crudOf('/msg/message-target');
const bindingApi = crudOf('/msg/message-target-channel');
const messageApi = crudOf('/msg/message');
const categoryApi = crudOf('/msg/target-category');
const channelApi = crudOf('/msg/channel');
const categoryChannelApi = crudOf('/msg/target-category-channel');

interface TargetOptions {
  messages: Row[];
  categories: Row[];
  channels: Row[];
  categoryChannels: Row[];
  bindings: Row[];
  targets: Row[];
  failed: boolean;
}

const EMPTY_TARGET_OPTIONS: TargetOptions = {
  messages: [],
  categories: [],
  channels: [],
  categoryChannels: [],
  bindings: [],
  targets: [],
  failed: false,
};

type DirectoryNameMaps = Partial<Record<DirectoryKind, Map<string, DirectoryEntry>>>;

interface TargetDraft {
  targetCategoryId: string;
  targetMode: TargetMode;
  targetId: string;
  conditions: ConditionRow[];
  channelIds: string[];
}

const EMPTY_DRAFT: TargetDraft = {
  targetCategoryId: '',
  targetMode: 'pick',
  targetId: '',
  conditions: [],
  channelIds: [],
};

interface FormErrors {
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

/** # 消息目标页 */
export default function MessageTargetPage() {
  const toast = useToast();
  const { sources } = useEventSources();
  const [activeSourceId, setActiveSourceId] = useState(ALL_SOURCES);
  const [searchText, setSearchText] = useState('');
  const [keyword, setKeyword] = useState('');
  const [selectedMessageId, setSelectedMessageId] = useState<string | undefined>(undefined);

  const loadOptions = useCallback(async (): Promise<TargetOptions> => {
    const results = await Promise.allSettled([
      messageApi.list(),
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
      categories: pick(1),
      channels: pick(2),
      categoryChannels: pick(3),
      bindings: pick(4),
      targets: pick(5),
      failed: results.some((result) => result.status === 'rejected'),
    };
  }, []);
  const {
    data: options,
    loading: optionsLoading,
    reload: reloadOptions,
  } = useAsync(loadOptions, [], EMPTY_TARGET_OPTIONS, 'msg-message-target-options');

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

  const messageLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of options.messages) {
      map.set(String(row.id), String(row.name || row.eventCode || shortId(String(row.id))));
    }
    return map;
  }, [options.messages]);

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

  const defaultChannelsOf = useCallback(
    (categoryId: string) => {
      if (!categoryId) return [];
      const rows = options.categoryChannels.filter(
        (row) => String(row.targetCategoryId) === categoryId,
      );
      const defaults = rows
        .filter((row) => Boolean(row.isDefault))
        .map((row) => String(row.channelId));
      const chosen = defaults.length ? defaults : rows.map((row) => String(row.channelId));
      return [...new Set(chosen)].filter((id) => channelRows.has(id));
    },
    [options.categoryChannels, channelRows],
  );

  const visibleMessages = useMemo(() => {
    const matches = keywordMatcher(keyword);
    return [...options.messages]
      .filter((row) => !activeSourceId || String(row.eventSourceId) === activeSourceId)
      .sort((left, right) =>
        String(left.eventCode ?? '').localeCompare(String(right.eventCode ?? '')),
      )
      .filter((row) =>
        matches(`${String(row.name ?? '')}\n${String(row.eventCode ?? '')}`),
      );
  }, [options.messages, activeSourceId, keyword]);

  /** 当前筛选下选中项不在了就自动落到第一条，避免右栏显示一条左栏看不见的消息 */
  useEffect(() => {
    if (selectedMessageId && visibleMessages.some((row) => String(row.id) === selectedMessageId)) {
      return;
    }
    setSelectedMessageId(visibleMessages.length ? String(visibleMessages[0].id) : undefined);
  }, [visibleMessages, selectedMessageId]);

  const selectedMessage = useMemo(
    () => visibleMessages.find((row) => String(row.id) === selectedMessageId),
    [visibleMessages, selectedMessageId],
  );

  const fetchTargets = useCallback(
    (params: PageQuery) => targetApi.page({ ...params, _orderBy: 'create_ms:asc' }),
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
  } = usePagedQuery<Row>(fetchTargets, {}, 10, 'msg-message-targets-by-message', {
    enabled: Boolean(selectedMessageId),
    keepPrevious: false,
  });

  useEffect(() => {
    if (selectedMessageId) {
      searchTargets({ messageId: selectedMessageId });
    }
  }, [selectedMessageId, searchTargets]);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [draft, setDraft] = useState<TargetDraft>(EMPTY_DRAFT);
  const [formErrors, setFormErrors] = useState<FormErrors>({});
  const [channelsTouched, setChannelsTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<Row | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);
  const [auditPassword, setAuditPassword] = useState('');
  const [auditError, setAuditError] = useState('');
  const [deleting, setDeleting] = useState(false);

  const draftCategory = categoryRows.get(draft.targetCategoryId);
  const draftSubjectSource = subjectSourceOf(draftCategory);
  const draftTargetKeys = splitTargetKeys(draftCategory?.targetKeys);
  const draftModes = modesForCategory(draftCategory, Boolean(draftSubjectSource));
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

  const openAdd = () => {
    if (!selectedMessage) return;
    setEditing(null);
    setDraft({ ...EMPTY_DRAFT, conditions: [], channelIds: [] });
    setChannelsTouched(false);
    setFormErrors({});
    setFormOpen(true);
  };

  const openEdit = (row: Row) => {
    const category = categoryRows.get(String(row.targetCategoryId));
    const parsed = parseConditions(row.matchLabels);
    if (parsed.invalid) {
      toast.info('这条目标原有的生效条件无法解析，保存前请重新填写，否则条件会被清空');
    }
    setEditing(row);
    setDraft({
      targetCategoryId: String(row.targetCategoryId ?? ''),
      targetMode: targetModeOf(row.targetId, category),
      targetId: String(row.targetId ?? ''),
      conditions: parsed.rows,
      channelIds: channelsByTarget.get(String(row.id)) ?? [],
    });
    setChannelsTouched(true);
    setFormErrors({});
    setFormOpen(true);
  };

  const changeCategory = (categoryId: string) => {
    const category = categoryRows.get(categoryId);
    const mode = defaultTargetMode(category, Boolean(subjectSourceOf(category)));
    setDraft((previous) => ({
      ...previous,
      targetCategoryId: categoryId,
      targetMode: mode,
      targetId: '',
      channelIds:
        !editing && !channelsTouched ? defaultChannelsOf(categoryId) : previous.channelIds,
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
    setChannelsTouched(true);
    setDraft((previous) => ({ ...previous, channelIds }));
    setFormErrors((previous) => ({ ...previous, channels: undefined }));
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
    if (!selectedMessage || saving) return;
    const nextErrors: FormErrors = {};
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
    if (!draft.channelIds.length) {
      nextErrors.channels = '请至少选择一个投递渠道';
    }
    const built = buildMatchLabels(draft.conditions);
    if (!built.ok) {
      nextErrors.conditions = built.error;
    }
    setFormErrors(nextErrors);
    if (!built.ok || Object.values(nextErrors).some(Boolean)) return;

    const body: Record<string, unknown> = {
      messageId: String(selectedMessage.id),
      targetCategoryId: draft.targetCategoryId,
      targetId: draft.targetMode === 'pick' ? draft.targetId.trim() : '',
      matchLabels: built.matchLabels,
      channelIds: draft.channelIds,
    };
    if (editing) body.id = editing.id;
    setSaving(true);
    try {
      if (editing) {
        await targetApi.modify(body);
        toast.success('修改成功');
      } else {
        await targetApi.add(body);
        toast.success('新增成功');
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

  const remove = (row: Row) => {
    setDeleteTarget(row);
    setAuditPassword('');
    setAuditError('');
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

  const renderTargetCard = (row: Row, index: number) => {
    const target = resolveTarget(row);
    const parsed = parseConditions(row.matchLabels);
    const conditions = parsed.rows;
    const channelItems = rowChannels(row);
    return (
      <article
        key={String(row.id)}
        aria-label={`目标 ${index + 1}`}
        className="rounded-xl border border-line bg-surface px-3.5 py-3"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent">{target.categoryName}</Badge>
              {target.mono ? (
                <span className="break-all font-mono text-[12.5px] font-medium text-ink">
                  {target.name}
                </span>
              ) : (
                <span
                  className={cn(
                    'break-all text-[13px] font-medium',
                    target.missing ? 'text-warn' : 'text-ink',
                  )}
                >
                  {target.name}
                </span>
              )}
              {target.mode === 'label' ? <Badge tone="info">动态</Badge> : null}
              {target.detail ? (
                <span className="font-mono text-[11px] text-muted">{target.detail}</span>
              ) : null}
              {target.missing ? <Badge tone="warn">未找到</Badge> : null}
              {target.disabled ? <Badge tone="warn">对象已停用</Badge> : null}
            </div>

            <dl className="mt-2 grid grid-cols-[56px_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5 text-[12px]">
              <dt className="pt-0.5 text-muted">生效条件</dt>
              <dd className="min-w-0 text-ink-soft">
                {parsed.invalid ? (
                  <span className="text-danger">条件格式异常，请编辑后重新保存</span>
                ) : conditions.length === 0 ? (
                  <span className="text-muted">始终生效（不限消息标签）</span>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {conditions.map((condition, conditionIndex) => (
                      <ConditionChip
                        key={`${condition.key ?? ''}-${conditionIndex}`}
                        desc={describeCondition(condition, options.messages)}
                      />
                    ))}
                  </div>
                )}
              </dd>
              <dt className="pt-0.5 text-muted">投递渠道</dt>
              <dd className="min-w-0 text-ink-soft">
                {channelItems.length === 0 ? (
                  <span className="text-danger">未绑定渠道（不会投递）</span>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {channelItems.map((item) => (
                      <ChannelChip key={item.id} item={item} />
                    ))}
                  </div>
                )}
              </dd>
            </dl>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="xs"
              icon={<Eye className="size-3.5" />}
              onClick={() => setDetail(row)}
            >
              详情
            </Button>
            <Button
              variant="ghost"
              size="xs"
              icon={<Pencil className="size-3.5" />}
              onClick={() => openEdit(row)}
            >
              编辑
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="text-danger"
              icon={<Trash2 className="size-3.5" />}
              onClick={() => remove(row)}
            >
              删除
            </Button>
          </div>
        </div>
      </article>
    );
  };

  const detailCategory = detail ? categoryRows.get(String(detail.targetCategoryId)) : undefined;
  const detailResolved = detail ? resolveTarget(detail) : undefined;
  const detailConditions = detail ? parseConditions(detail.matchLabels) : undefined;
  const detailChannels = detail ? rowChannels(detail) : [];

  const selectedName = selectedMessage
    ? String(selectedMessage.name || selectedMessage.eventCode || shortId(String(selectedMessage.id)))
    : '';
  const selectedEventCode = selectedMessage ? String(selectedMessage.eventCode ?? '') : '';
  const selectedSourceName = selectedMessage
    ? sourceLabels.get(String(selectedMessage.eventSourceId)) ?? ''
    : '';
  const selectedCount = selectedMessageId
    ? targetCountByMessage.get(selectedMessageId) ?? 0
    : 0;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="shrink-0">
        <SourceTabs sources={sources} value={activeSourceId} onChange={setActiveSourceId} />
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
                {optionsLoading ? '加载中…' : `${visibleMessages.length} 条`}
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
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {optionsLoading ? (
                <LoadingBlock label="加载消息…" />
              ) : visibleMessages.length === 0 ? (
                <p className="px-2 py-8 text-center text-[12px] text-muted">没有匹配的消息</p>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {visibleMessages.map((message) => {
                    const id = String(message.id);
                    const active = id === selectedMessageId;
                    const count = targetCountByMessage.get(id) ?? 0;
                    const sourceName = sourceLabels.get(String(message.eventSourceId));
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedMessageId(id)}
                        className={cn(
                          'w-full rounded-lg border px-2.5 py-2 text-left transition-colors',
                          active
                            ? 'border-accent/30 bg-accent-soft'
                            : 'border-transparent hover:bg-sunken',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              'truncate text-[12.5px] font-medium',
                              active ? 'text-accent-strong' : 'text-ink',
                            )}
                          >
                            {String(message.name || message.eventCode || shortId(id))}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 text-[11px]',
                              count > 0 ? 'text-muted' : 'text-warn',
                            )}
                          >
                            {count > 0 ? `${count} 个目标` : '未配置'}
                          </span>
                        </div>
                        <div className="mt-1 flex min-w-0 items-center gap-1.5">
                          {!activeSourceId && sourceName ? (
                            <span className="shrink-0 rounded bg-sunken px-1 py-0.5 text-[10.5px] leading-none text-muted">
                              {sourceName}
                            </span>
                          ) : null}
                          <span className="truncate font-mono text-[10.5px] leading-none text-muted">
                            {String(message.eventCode ?? '')}
                          </span>
                          {message.enabled === false ? (
                            <span className="shrink-0 text-[10.5px] leading-none text-warn">
                              已停用
                            </span>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        }
        second={
          <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-surface">
            {selectedMessage ? (
              <>
                <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-[15px] font-semibold text-ink">{selectedName}</h2>
                      {selectedSourceName ? <Badge tone="neutral">{selectedSourceName}</Badge> : null}
                      {selectedMessage.enabled === false ? <Badge tone="warn">消息已停用</Badge> : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
                      <span className="break-all font-mono">{selectedEventCode}</span>
                      {selectedEventCode ? (
                        <CopyButton value={selectedEventCode} label="复制事件编码" />
                      ) : null}
                      <span>·</span>
                      <span>{loading ? '加载中…' : `${selectedCount} 个目标`}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RotateCcw className="size-3.5" />}
                      onClick={reloadTargets}
                      loading={loading}
                    >
                      刷新
                    </Button>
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
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                  {error ? (
                    <ErrorBlock error={error} onRetry={reloadTargets} title="消息目标读取失败" />
                  ) : loading ? (
                    <LoadingBlock label="加载消息目标…" />
                  ) : data.list.length === 0 ? (
                    <EmptyState
                      title="这条消息还没有配置接收目标"
                      description="没有目标时，这条消息不会投递给任何人。点击右上角「新增目标」开始配置。"
                    />
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      {data.list.map((row, index) => renderTargetCard(row, index))}
                    </div>
                  )}
                  {data.total > pageSize ? (
                    <div className="mt-3 overflow-hidden rounded-lg border border-line">
                      <Pagination
                        page={pageNum}
                        size={pageSize}
                        total={data.total}
                        onPage={setPageNum}
                        onSizeChange={setPageSize}
                        sizeOptions={[10, 20, 50]}
                      />
                    </div>
                  ) : null}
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
                        : '请选择一条消息'
                  }
                  description={
                    optionsLoading
                      ? undefined
                      : visibleMessages.length === 0
                        ? '调整左侧来源页签或搜索关键字后再试。'
                        : '在左侧选择一条消息，查看并配置它的接收目标。'
                  }
                />
              </div>
            )}
          </div>
        }
      />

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
          {selectedMessage ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-sunken px-3 py-2">
              <span className="text-[12px] text-muted">所属消息</span>
              <span className="text-[13px] font-medium text-ink">{selectedName}</span>
              <span className="break-all font-mono text-[11.5px] text-muted">{selectedEventCode}</span>
            </div>
          ) : null}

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
                  不配条件表示这条消息每次触发都会发给这个目标；配了条件后，消息标签要同时满足全部条件才生效。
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
                          placeholder="条件字段，如 policyCode"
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

              <Field label="投递渠道" required error={formErrors.channels}>
                <ChannelPicker
                  channels={options.channels}
                  value={draft.channelIds}
                  onChange={changeChannels}
                />
                <p className="mt-1 text-[11.5px] leading-4 text-muted">
                  可多选；新建时已按目标类别的默认渠道预选，可按需调整。至少选择一个渠道才能保存。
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
              {detailChannels.length === 0 ? (
                <span className="text-danger">未绑定渠道（不会投递）</span>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {detailChannels.map((item) => (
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