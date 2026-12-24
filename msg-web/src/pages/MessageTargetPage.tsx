import type { PageQuery } from "@/lib/api-types";
/**
 * # 消息目标（含渠道绑定）
 *
 * 「这个目标发给谁」和「走哪几条渠道」是同一份配置，所以渠道多选直接放在
 * 新增/编辑弹窗里，且至少选一条才能保存。后端在同一个事务里写目标与绑定行，
 * 列表上的「渠道」列把该目标的所有绑定合并成一组标签展示。
 *
 * 新增时按目标类别的「默认渠道集」预填（is_default 优先），用户可调整；
 * 保存后默认渠道不再参与投递，只保留为下次新建的模板。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, RotateCcw, Search } from 'lucide-react';
import { useToast } from '@/components/ui/overlay';
import { AuditPasswordField, verifyAuditPassword } from '@/components/ui/audit-password';
import { Form } from '@/components/ui/form';
import {
  AutoComplete,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Modal,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from '../components/ui/compat';
import { crudOf } from '../api/crud';
import type { DirectoryBundle, DirectoryKind } from '../api/directory';
import type { Row } from '../api/types';
import { DirectoryPicker } from '../components/picker/directory-picker';
import SourceTabs, { ALL_SOURCES } from '../components/SourceTabs';
import { FieldTip } from '../components/FieldTip';
import { SpecTable, specColumnFilterParams, type SpecColumn, type SpecSort } from '../components/SpecTable';
import { orderByParam } from '../lib/table-sort';
import type { ColumnFilterValues } from '../components/crud/column-filter';
import { usePagedQuery } from '@/lib/usePagedQuery';
import { useDirectoryOptions } from '../hooks/useDirectoryOptions';
import { useEventSources } from '../hooks/useEventSources';
import { errorMessage, formatMs, shortId } from '@/lib/format';

const targetApi = crudOf('/msg/message-target');
const targetSearchApi = crudOf('/msg/message-target/search');
const bindingApi = crudOf('/msg/message-target-channel');
const messageApi = crudOf('/msg/message');
const categoryApi = crudOf('/msg/target-category');
const channelApi = crudOf('/msg/channel');
const categoryChannelApi = crudOf('/msg/target-category-channel');

interface TargetFormValues extends Record<string, unknown> {
  messageId?: string;
  targetCategoryId?: string;
  targetId?: string;
  channelIds?: string[];
  /** 生效条件：键值对，保存时拼成 JSON 写进 matchLabels */
  conditions?: { key?: string; value?: string }[];
}

/** 常用的条件键：报警催办分流靠 policyCode，其余按需用 */
const CONDITION_KEY_OPTIONS = [
  { value: 'policyCode', label: 'policyCode（报警事件码）' },
  { value: 'alertLevelId', label: 'alertLevelId（报警级别）' },
  { value: 'timeoutKind', label: 'timeoutKind（催办类型）' },
  { value: 'regionId', label: 'regionId（区域）' },
  { value: 'locatorCode', label: 'locatorCode（定位卡）' },
  { value: 'cardCode', label: 'cardCode（卡号）' },
];

/**
 * 条件值的可选项：能枚举的就不让手输，写错一个字符就等于这条目标永远不命中。
 *
 * `policyCode` 取消息字典里已有的报警事件码，`timeoutKind` 固定两个值，其余自由填。
 */
function conditionValueOptions(
  key: string,
  messages: Row[],
): { value: string; label: string }[] {
  if (key === 'policyCode') {
    return messages
      .map((row) => String(row.eventCode ?? ''))
      .filter((code) => code.startsWith('alarm.'))
      .sort()
      .map((code) => ({ value: code, label: code }));
  }
  if (key === 'timeoutKind') {
    return [
      { value: 'unconfirmed', label: 'unconfirmed（超时未确认）' },
      { value: 'unhandled', label: 'unhandled（超时未处理）' },
    ];
  }
  return [];
}

/** 把 `matchLabels` 原串解析回键值对；非法时 rows 为空并回报 invalid */
function parseConditions(raw?: string): {
  rows: { key?: string; value?: string }[];
  invalid: boolean;
} {
  const text = String(raw ?? '').trim();
  if (!text || text === '{}') {
    return { rows: [], invalid: false };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { rows: [], invalid: true };
    }
    return {
      rows: Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
        key,
        value: String(value),
      })),
      invalid: false,
    };
  } catch {
    return { rows: [], invalid: true };
  }
}

const SUBJECT_SOURCES: Record<string, DirectoryKind> = {
  user: 'user',
  role: 'role',
  org: 'org',
};

/** 外键选项折成选择面板用的目录：无树、无分组，只有可搜索的条目 */
function toBundle(
  rows: Row[],
  labelOf: (row: Row) => string,
): DirectoryBundle {
  return {
    entries: rows.map((row) => {
      const label = labelOf(row);
      return { id: String(row.id), name: label, label, detail: `#${String(row.id)}` };
    }),
    tree: [],
    groupsByEntry: new Map(),
  };
}

function labelOfChannel(row: Row): string {
  return String(row.name || row.channelType || shortId(row.id));
}

/** # 消息目标页 */
export default function MessageTargetPage() {
  const toast = useToast();
  const [form] = Form.useForm<TargetFormValues>();
  const { sources } = useEventSources();
  const [activeSourceId, setActiveSourceId] = useState(ALL_SOURCES);

  const [messages, setMessages] = useState<Row[]>([]);
  const [categories, setCategories] = useState<Row[]>([]);
  const [channels, setChannels] = useState<Row[]>([]);
  const [categoryChannels, setCategoryChannels] = useState<Row[]>([]);
  const [bindings, setBindings] = useState<Row[]>([]);
  const [optionsError, setOptionsError] = useState('');

  const [draft, setDraft] = useState<{ messageId?: string; targetCategoryId?: string; targetId?: string }>({});
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<Row | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);
  const [auditPassword, setAuditPassword] = useState('');
  const [auditError, setAuditError] = useState('');
  const [deleting, setDeleting] = useState(false);
  /** 列头三态排序：服务端 `_orderBy`，null 用默认「最近更新在前」 */
  const [sorts, setSorts] = useState<SpecSort[]>([]);
  /** 表头列筛选：值只管显示，参数由 `specColumnFilterParams` 现算 */
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({});
  const [columnParams, setColumnParams] = useState<PageQuery>({});

  /** 目标没有来源列：按目标关联的消息把来源条件翻译成 messageId 列表条件 */
  const fetchPage = useCallback(
    (params: PageQuery) => {
      const merged: PageQuery = { ...params, ...columnParams };
      if (!activeSourceId) {
        return targetApi.page(merged);
      }
      const ids = messages
        .filter((row) => String(row.eventSourceId) === activeSourceId)
        .map((row) => String(row.id));
      if (!ids.length) {
        return targetSearchApi.page({ ...merged, 'message_id-op': 'af' });
      }
      const scoped: Record<string, string | number | boolean | null | undefined> = {
        ...merged,
        'message_id-op': 'il',
      };
      ids.forEach((id, index) => {
        scoped[`message_id-${index}`] = id;
      });
      return targetSearchApi.page(scoped);
    },
    [activeSourceId, columnParams, messages],
  );
  const { data, loading, error, pageNum, pageSize, search, reload, setPageNum, setPageSize } =
    usePagedQuery<Row>(fetchPage, {}, 10, 'msg-targets-page');

  /** 选项与绑定一次性拉全；目标/渠道都是配置表，量不大 */
  const loadOptions = useCallback(async () => {
    const results = await Promise.allSettled([
      messageApi.list(),
      categoryApi.list(),
      channelApi.list(),
      categoryChannelApi.list(),
      bindingApi.list(),
    ]);
    const values = results.map((result) => (result.status === 'fulfilled' ? result.value : []));
    setMessages(values[0]);
    setCategories(values[1]);
    setChannels(values[2]);
    setCategoryChannels(values[3]);
    setBindings(values[4]);
    const failed = results.some((result) => result.status === 'rejected');
    setOptionsError(failed ? '部分下拉选项加载失败，列表仍可正常使用' : '');
  }, []);
  useEffect(() => {
    void loadOptions();
  }, [loadOptions]);

  const channelsByTarget = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of bindings) {
      const key = String(row.messageTargetId);
      const list = map.get(key) ?? [];
      list.push(String(row.channelId));
      map.set(key, list);
    }
    return map;
  }, [bindings]);

  const channelLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of channels) {
      map.set(String(row.id), labelOfChannel(row));
    }
    return map;
  }, [channels]);

  const messageLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of messages) {
      map.set(String(row.id), String(row.name || row.eventCode || shortId(row.id)));
    }
    return map;
  }, [messages]);

  /** 当前来源下的消息：既是页签过滤条件，也是新增时可选的消息范围 */
  const sourceMessages = useMemo(
    () =>
      activeSourceId
        ? messages.filter((row) => String(row.eventSourceId) === activeSourceId)
        : messages,
    [activeSourceId, messages],
  );

  const categoryRows = useMemo(() => {
    const map = new Map<string, Row>();
    for (const row of categories) {
      map.set(String(row.id), row);
    }
    return map;
  }, [categories]);

  /** 类别默认渠道：is_default 优先，一条都没标时取该类别全部绑定 */
  const defaultChannelsOf = useCallback(
    (categoryId: string) => {
      const rows = categoryChannels.filter((row) => String(row.targetCategoryId) === categoryId);
      const defaults = rows
        .filter((row) => Boolean(row.isDefault))
        .map((row) => String(row.channelId));
      const chosen = defaults.length ? defaults : rows.map((row) => String(row.channelId));
      return [...new Set(chosen)];
    },
    [categoryChannels],
  );

  const watchedCategoryId = Form.useWatch('targetCategoryId', form);
  /** 条件行要随输入实时重算可选项，必须用 useWatch 订阅，getFieldValue 不会触发重渲染 */
  const watchedConditions = Form.useWatch('conditions', form) as TargetFormValues['conditions'];
  const categoryRow = categoryRows.get(String(watchedCategoryId ?? ''));
  const categoryCode = String(categoryRow?.code ?? '');
  const subjectSource = SUBJECT_SOURCES[categoryCode];
  const subjectTargetKeys = String(categoryRow?.targetKeys ?? '').trim();
  const directory = useDirectoryOptions(subjectSource, formOpen);
  const lastCategory = useRef<string | undefined>(undefined);

  /** 新增时选类别就按默认渠道预填；只在类别真正变化时覆盖，用户改过的渠道不会被冲掉 */
  useEffect(() => {
    if (!formOpen || editing) {
      return;
    }
    const next = watchedCategoryId ? String(watchedCategoryId) : undefined;
    if (!next || lastCategory.current === next) {
      return;
    }
    lastCategory.current = next;
    form.setFieldValue('channelIds', defaultChannelsOf(next));
  }, [formOpen, editing, watchedCategoryId, defaultChannelsOf, form]);

  /** 类别声明了目标标识键时，标识由事件标签决定，不在这里保存 */
  useEffect(() => {
    if (formOpen && subjectTargetKeys) {
      form.setFieldValue('targetId', '');
    }
  }, [formOpen, subjectTargetKeys, form]);

  const channelBundle = useMemo(() => toBundle(channels, labelOfChannel), [channels]);
  const messageBundle = useMemo(
    () => toBundle(sourceMessages, (row) => String(row.name || row.eventCode || shortId(row.id))),
    [sourceMessages],
  );
  const messageOptions = messageBundle.entries.map((entry) => ({ value: entry.id, label: entry.label }));
  const categoryOptions = categories.map((row) => ({
    value: String(row.id),
    label: String(row.name || row.code || shortId(row.id)),
  }));
  const channelOptions = channelBundle.entries.map((entry) => ({ value: entry.id, label: entry.label }));

  const applyFilters = (next: typeof draft, nextSorts = sorts) => {
    search({
      messageId: next.messageId || undefined,
      targetCategoryId: next.targetCategoryId || undefined,
      targetId: next.targetId?.trim() || undefined,
      _orderBy: orderByParam(nextSorts, 'update_ms:desc'),
    });
  };

  /** 选择类控件与输入框清空立即重查；文本输入仍走回车/查询按钮。 */
  const commitFilters = (patch: Partial<typeof draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    applyFilters(next);
  };

  const resetFilters = () => {
    setDraft({});
    setSorts([]);
    search({ _orderBy: 'update_ms:desc' });
  };

  /** 切换来源后：清掉不属于该来源的消息筛选，并按新来源重查 */
  const changeSource = (sourceId: string) => {
    const next = { ...draft };
    if (
      sourceId &&
      next.messageId &&
      !messages.some(
        (row) => String(row.id) === next.messageId && String(row.eventSourceId) === sourceId,
      )
    ) {
      next.messageId = undefined;
    }
    setDraft(next);
    setActiveSourceId(sourceId);
    applyFilters(next);
  };

  /** 消息列表异步到达后，来源条件才完整，需要按同一份筛选重查一次 */
  useEffect(() => {
    applyFilters(draft);
    // 只关心来源与消息字典的变化；applyFilters/draft 每次渲染都是新的
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSourceId, messages]);

  const openAdd = () => {
    setEditing(null);
    form.resetFields();
    lastCategory.current = undefined;
    form.setFieldsValue({
      targetId: '',
      channelIds: [],
      conditions: [],
      // 来源下只有一条消息时直接选中，多条时让用户在受限列表里挑
      ...(activeSourceId && sourceMessages.length === 1
        ? { messageId: String(sourceMessages[0].id) }
        : {}),
    });
    setFormOpen(true);
  };

  const openEdit = (row: Row) => {
    setEditing(row);
    form.resetFields();
    const parsed = parseConditions(String(row.matchLabels ?? ''));
    if (parsed.invalid) {
      toast.info('这条目标原有的生效条件无法解析，保存前请重新填写，否则条件会被清空');
    }
    form.setFieldsValue({
      messageId: String(row.messageId),
      targetCategoryId: String(row.targetCategoryId),
      targetId: String(row.targetId ?? ''),
      channelIds: channelsByTarget.get(String(row.id)) ?? [],
      conditions: parsed.rows,
    });
    setFormOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    const channelIds = (values.channelIds ?? []).map(String);
    if (!channelIds.length) {
      toast.error('请至少绑定一个渠道');
      return;
    }
    // 条件：键值对拼成 JSON；空键的行直接忽略，重复键必须报错——
    // JSON 里的重复键是后者覆盖前者，静默丢一条就是「目标永远不命中」。
    const conditionMap: Record<string, string> = {};
    for (const row of values.conditions ?? []) {
      const key = String(row?.key ?? '').trim();
      if (!key) {
        continue;
      }
      if (key in conditionMap) {
        toast.error(`生效条件的键重复：${key}`);
        return;
      }
      conditionMap[key] = String(row.value ?? '').trim();
    }
    const matchLabels = Object.keys(conditionMap).length ? JSON.stringify(conditionMap) : '';
    const body: Record<string, unknown> = {
      messageId: String(values.messageId),
      targetCategoryId: String(values.targetCategoryId),
      targetId: values.targetId ?? '',
      matchLabels,
      channelIds,
    };
    if (editing) {
      body.id = editing.id;
    }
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
      await loadOptions();
      reload();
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
      setAuditPassword('');
      await loadOptions();
      reload();
    } catch (reason) {
      setAuditError(errorMessage(reason));
    } finally {
      setDeleting(false);
    }
  };

  const columns: SpecColumn<Row>[] = [
    {
      title: '消息',
      dataIndex: 'messageId',
      width: 190,
      // 身份列：左固定，横向滚动时保持可见
      fixed: 'left',
      // 后端列名 `message_id` 是数值列，只能按等值/区间筛，不能 il
      filter: { field: 'message_id', type: 'number' },
      render: (value: string) => (
        <Tooltip title={String(value)}>
          <span>{messageLabels.get(String(value)) ?? shortId(value)}</span>
        </Tooltip>
      ),
    },
    {
      title: '目标类别',
      dataIndex: 'targetCategoryId',
      width: 150,
      filter: {
        field: 'target_category_id', type: 'number',
        options: categoryOptions.map((option) => ({ value: String(option.value), label: String(option.label) })),
      },
      render: (value: string) => <>{categoryRows.get(String(value))?.name ?? shortId(value)}</>,
    },
    {
      title: '目标标识',
      dataIndex: 'targetId',
      width: 180,
      filter: { field: 'target_id', type: 'text', placeholder: '目标标识包含' },
      render: (value: string) =>
        value ? <Typography.Text className="msg-mono">{value}</Typography.Text> : <Tag>全部目标</Tag>,
    },
    {
      title: '生效条件',
      dataIndex: 'matchLabels',
      width: 260,
      filter: { field: 'match_labels', type: 'text', placeholder: '条件包含' },
      render: (value: string) => {
        const { rows } = parseConditions(value);
        if (!rows.length) {
          return <Typography.Text type="secondary">无条件</Typography.Text>;
        }
        return (
          <Space size={[4, 4]} wrap>
            {rows.map((row) => (
              <Tag key={row.key} color="geekblue">
                {row.key}={row.value}
              </Tag>
            ))}
          </Space>
        );
      },
    },
    {
      title: '渠道',
      key: 'channels',
      width: 240,
      render: (_value, row) => {
        const ids = channelsByTarget.get(String(row.id)) ?? [];
        if (!ids.length) {
          return <Typography.Text type="secondary">未绑定（无法投递）</Typography.Text>;
        }
        return (
          <Space size={[4, 4]} wrap>
            {ids.map((id) => (
              <Tag key={id} color="blue">
                {channelLabels.get(id) ?? shortId(id)}
              </Tag>
            ))}
          </Space>
        );
      },
    },
    { title: '更新时间', dataIndex: 'updateMs', width: 180, render: (value: string) => <span className="msg-mono msg-nowrap">{formatMs(value)}</span> },
    {
      title: '操作',
      key: 'actions',
      width: 170,
      fixed: 'right',
      render: (_value, row) => (
        <Space size={4} className="msg-table-actions">
          <Button type="link" size="small" onClick={() => setDetail(row)}>
            详情
          </Button>
          <Button type="link" size="small" onClick={() => openEdit(row)}>
            编辑
          </Button>
          <Button type="link" size="small" danger onClick={() => remove(row)}>
            删除
          </Button>
        </Space>
      ),
    },
  ];

  const subjectField = (
    <Form.Item
      name="targetId"
      label="目标标识"
    >
      <FieldTip tip={subjectTargetKeys ? `目标标识由事件标签中的 ${subjectTargetKeys} 决定，无需填写` : undefined}>
        {subjectTargetKeys ? (
          <Input disabled placeholder="由事件标签决定" />
        ) : !subjectSource ? (
          <Input allowClear maxLength={100} placeholder="留空表示该类别下的全部目标" />
        ) : directory.error ? (
          <Input allowClear maxLength={100} placeholder="目录加载失败，请手动填写编号" />
        ) : (
          <DirectoryPicker
            bundle={directory.bundle}
            kind={subjectSource}
            loading={directory.loading}
            title="选择目标"
            placeholder="请选择目标"
            nameLabel="目标"
            emptyText="目录里还没有可选目标"
          />
        )}
      </FieldTip>
    </Form.Item>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, height: '100%', minHeight: 0 }}>
      <SourceTabs sources={sources} value={activeSourceId} onChange={changeSource} />
      <Card variant="borderless">
        <Space wrap align="center">
          <Select
            allowClear
            showSearch
            className="msg-filter-control"
            style={{ width: 220 }}
            placeholder="消息"
            options={messageOptions}
            value={draft.messageId}
            onChange={(value) => commitFilters({ messageId: value })}
          />
          <Select
            allowClear
            showSearch
            className="msg-filter-control"
            style={{ width: 180 }}
            placeholder="目标类别"
            options={categoryOptions}
            value={draft.targetCategoryId}
            onChange={(value) => commitFilters({ targetCategoryId: value })}
          />
          <Input
            allowClear
            className="msg-filter-control"
            style={{ width: 180 }}
            placeholder="目标标识"
            value={draft.targetId}
            onChange={(event) => setDraft((prev) => ({ ...prev, targetId: event.target.value }))}
            onClear={() => commitFilters({ targetId: '' })}
            onPressEnter={() => applyFilters(draft)}
          />
          <Button type="primary" icon={<Search size={14} />} onClick={() => applyFilters(draft)}>
            查询
          </Button>
          <Button icon={<RotateCcw size={14} />} onClick={resetFilters}>
            重置
          </Button>
          <Button icon={<RotateCcw size={14} />} onClick={reload}>
            刷新
          </Button>
        </Space>
        {optionsError && (
          <Typography.Text type="warning" style={{ display: 'block', marginTop: 8 }}>
            {optionsError}
          </Typography.Text>
        )}
      </Card>

      <Card
        variant="borderless"
        title={
          <Space>
            <span>消息目标</span>
            <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 'normal' }}>
              渠道是目标的必填项，新增时按类别默认渠道预填
            </Typography.Text>
          </Space>
        }
        extra={
          <Button type="primary" icon={<Plus size={14} />} onClick={openAdd}>
            新增消息目标
          </Button>
        }
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', paddingTop: 12 } }}
      >
        {error && <Empty description={error.message} />}
        <SpecTable<Row>
          pageKey="msg-message-target"
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={data.list}
          minWidth={1370}
          onReload={reload}
          columnFilters={columnFilters}
          onColumnFiltersChange={(next) => {
            setColumnFilters(next);
            setColumnParams(specColumnFilterParams(columns, next));
            setPageNum(1);
          }}
          sorts={sorts}
          onSortsChange={(next) => {
            setSorts(next);
            applyFilters(draft, next);
          }}
          pagination={{
            current: pageNum,
            pageSize,
            total: Number(data.total) || 0,
            showSizeChanger: true,
            showTotal: (total) => `共 ${total} 条`,
            onChange: (nextPage, nextSize) => {
              if (nextSize !== pageSize) {
                setPageSize(nextSize);
              } else {
                setPageNum(nextPage);
              }
            },
          }}
        />
      </Card>

      <Modal
        open={formOpen}
        title={editing ? '编辑消息目标' : '新增消息目标'}
        onCancel={() => setFormOpen(false)}
        onOk={() => void submit()}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        width={680}
        destroyOnHidden
      >
        <Form form={form}>
          <Form.Item name="messageId" label="消息" rules={[{ required: true, message: '请选择消息' }]}>
            <DirectoryPicker
              bundle={messageBundle}
              title="选择消息"
              placeholder="请选择消息"
              nameLabel="消息"
              emptyText="还没有消息定义"
            />
          </Form.Item>
          <Form.Item
            name="targetCategoryId"
            label="目标类别"
            rules={[{ required: true, message: '请选择目标类别' }]}
          >
            <Select
              showSearch
              placeholder="请选择目标类别"
              options={categoryOptions}
              onChange={() => form.setFieldValue('targetId', '')}
            />
          </Form.Item>
          {subjectField}
          <Form.List name="conditions">
            {(fields, { add, remove }) => (
              <Form.Item label="生效条件">
                <FieldTip
                  tip="留空表示无条件生效；填了条件后，只有消息标签（labels）全部命中才投递给这个目标。同一消息可配多条不同条件的目标，例如 SOS 的「未确认」催办发应急队（timeoutKind=unconfirmed）、数据检查的某个检查项只发运维群（policyCode=dcc.check.123）、紧急级别额外抄送（alertLevelId=4）"
                >
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {fields.map((field) => {
                    const currentKey = String(
                      watchedConditions?.[field.name]?.key ?? '',
                    );
                    return (
                      <Space key={field.key} align="start" style={{ width: '100%' }}>
                        <Form.Item
                          name={[field.name, 'key']}
                          noStyle
                          rules={[{ required: true, message: '请填写条件键' }]}
                        >
                          <AutoComplete
                            style={{ width: 200 }}
                            placeholder="键，如 policyCode"
                            options={CONDITION_KEY_OPTIONS}
                            filterOption={(input, option) =>
                              String(option?.value ?? '')
                                .toLowerCase()
                                .includes(input.toLowerCase())
                            }
                          />
                        </Form.Item>
                        <Form.Item
                          name={[field.name, 'value']}
                          noStyle
                          rules={[{ required: true, message: '请填写条件值' }]}
                        >
                          <AutoComplete
                            style={{ width: 240 }}
                            placeholder="值"
                            options={conditionValueOptions(currentKey, messages)}
                          />
                        </Form.Item>
                        <Button type="text" danger onClick={() => remove(field.name)}>
                          删除
                        </Button>
                      </Space>
                    );
                  })}
                  <Button
                    type="dashed"
                    block
                    icon={<Plus size={14} />}
                    onClick={() => add({ key: '', value: '' })}
                  >
                    添加生效条件
                  </Button>
                </Space>
                </FieldTip>
              </Form.Item>
            )}
          </Form.List>
          <Form.Item
            name="channelIds"
            label="绑定渠道"
            rules={[{ required: true, type: 'array', min: 1, message: '请至少绑定一个渠道' }]}
          >
            <FieldTip tip="可多选；保存后该目标只从这些渠道投递">
              <Select
                mode="multiple"
                showSearch
                allowClear
                placeholder="请选择渠道"
                options={channelOptions}
                optionFilterProp="label"
              />
            </FieldTip>
          </Form.Item>
        </Form>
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
        maskClosable={!deleting}
      >
        <div className="space-y-3">
          <p className="rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            该目标的渠道绑定会一起删除，消息本身不受影响。删除需要审核口令。
          </p>
          <AuditPasswordField value={auditPassword} onChange={setAuditPassword} error={auditError || undefined} disabled={deleting} />
        </div>
      </Modal>

      <Drawer
        open={Boolean(detail)}
        title="消息目标详情"
        width={520}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="ID">
              <span className="msg-mono">{String(detail.id)}</span>
            </Descriptions.Item>
            <Descriptions.Item label="消息">
              {messageLabels.get(String(detail.messageId)) ?? shortId(String(detail.messageId))}
            </Descriptions.Item>
            <Descriptions.Item label="目标类别">
              {String(categoryRows.get(String(detail.targetCategoryId))?.name ?? '') ||
                shortId(String(detail.targetCategoryId))}
            </Descriptions.Item>
            <Descriptions.Item label="目标标识">
              {String(detail.targetId ?? '') || '全部目标'}
            </Descriptions.Item>
            <Descriptions.Item label="生效条件">
              {(() => {
                const { rows } = parseConditions(String(detail.matchLabels ?? ''));
                if (!rows.length) {
                  return '无条件生效';
                }
                return (
                  <Space size={[4, 4]} wrap>
                    {rows.map((row) => (
                      <Tag key={row.key} color="geekblue">
                        {row.key}={row.value}
                      </Tag>
                    ))}
                  </Space>
                );
              })()}
            </Descriptions.Item>
            <Descriptions.Item label="渠道">
              <Space size={[4, 4]} wrap>
                {(channelsByTarget.get(String(detail.id)) ?? []).map((id) => (
                  <Tag key={id} color="blue">
                    {channelLabels.get(id) ?? shortId(id)}
                  </Tag>
                ))}
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label="创建时间">
              <span className="msg-mono">{formatMs(detail.createMs as string)}</span>
            </Descriptions.Item>
            <Descriptions.Item label="更新时间">
              <span className="msg-mono">{formatMs(detail.updateMs as string)}</span>
            </Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>
    </div>
  );
}
