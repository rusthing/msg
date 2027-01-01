/**
 * # 消息详情（`/message/:id`）
 *
 * 一条消息的「概览 / 内容模板 / 接收目标 / 投递记录」四件事收在一页：
 * - 概览：基本信息 + 配置体检（能不能正常投递一眼可见）+ 最近 5 条投递；
 * - 内容模板：标题 / 内容 / 附加三段模板平铺展示，各自「编辑」提交后留在当前 tab；
 * - 接收目标：复用消息目标页的单消息模式（新增 / 批量改渠道 / 复制到其他消息 / 删除同一套）；
 * - 投递记录：固定当前消息条件的投递记录列表（点行仍可打开投递链路抽屉）。
 *
 * tab 状态放在地址栏 `?tab=overview|template|targets|delivery`，刷新和转发链接不丢。
 */
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Pencil, Send } from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  ErrorBlock,
  Field,
  Hint,
  Input,
  LoadingBlock,
  Panel,
  Select,
  Skeleton,
  Switch,
  Textarea,
} from '@/components/ui/primitives';
import { Modal, useToast } from '@/components/ui/overlay';
import { Tabs, type TabItem } from '@/components/ui/tabs';
import { DicStatusTag } from '@/components/ui/DicStatusTag';
import { crudOf } from '@/api/crud';
import { apiGetPage } from '@/api/client';
import type { MsgDeliveryVo, Row } from '@/api/types';
import { deliverStatusDic } from '@/dic';
import { useAsync } from '@/lib/useAsync';
import { useRefOptions } from '@/hooks/useRefOptions';
import { buildConfigInsights, useMsgConfigBundle } from '@/lib/msg-config';
import { errorMessage, formatMs, orDash } from '@/lib/format';
import { validateJsonTemplate, validateTemplate } from '@/utils/validation';
import MessageTargetPage from './MessageTargetPage';
import DeliveryPage from './DeliveryPage';

const messageApi = crudOf('/msg/message');

type DetailTab = 'overview' | 'template' | 'targets' | 'delivery';
const DETAIL_TABS: DetailTab[] = ['overview', 'template', 'targets', 'delivery'];

type TemplateKey = 'titleTemplate' | 'contentTemplate' | 'extTemplate';

const TEMPLATE_PANELS: {
  key: TemplateKey;
  title: string;
  hint: string;
  placeholder: string;
}[] = [
  {
    key: 'titleTemplate',
    title: '标题模板',
    hint: '纯文本模板；留空用发布方给的标题。过滤器示例 {{var:trim|truncate(20)}}、{{var:default(未知)}}',
    placeholder: '示例：{{levelName}} {{title}}',
  },
  {
    key: 'contentTemplate',
    title: '内容模板',
    hint: '纯文本模板；留空用发布方给的内容。示例 {{amount:fixed(2)}}、{{phone:mask(3,4)}}、{{createAt:time}}',
    placeholder: '示例：{{createAt:time}} {{content}}',
  },
  {
    key: 'extTemplate',
    title: '附加内容模板',
    hint: 'JSON 模板（生成结果会原样发送给接收方）；留空表示不追加附加内容。字符串变量要写 {{var:json}}',
    placeholder: 'JSON 模板，如 {"name": {{userName:json}}}',
  },
];

export default function MessageDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: DetailTab = DETAIL_TABS.includes(rawTab as DetailTab) ? (rawTab as DetailTab) : 'overview';
  const setTab = (next: DetailTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'overview') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  const detail = useAsync<Row | null>(
    () => messageApi.byId(id),
    [id],
    null,
    'msg-message-detail',
    { enabled: Boolean(id) },
  );
  const message = detail.data;
  const messageRows = useMemo(() => (message ? [message] : []), [message]);
  const refOptions = useRefOptions(['event-source', 'message-category', 'event-group'], messageRows, []);
  const bundle = useMsgConfigBundle();
  const insights = useMemo(() => buildConfigInsights(bundle.data), [bundle.data]);
  const summary = message ? insights.summaries.get(String(message.id)) : undefined;

  const recent = useAsync<{ total: number; list: MsgDeliveryVo[] } | null>(
    async () => {
      const page = await apiGetPage<MsgDeliveryVo>('/msg/delivery/search/page', {
        messageId: id,
        _page: 1,
        _size: 5,
        _orderBy: 'business_trigger_ms:desc',
      });
      return { total: Number(page.total), list: page.list };
    },
    [id],
    null,
    'msg-message-detail-deliveries',
    { enabled: Boolean(id) },
  );

  /* ---------- 启用开关 ---------- */
  const [toggling, setToggling] = useState(false);
  const toggleEnabled = async (next: boolean) => {
    if (!message || toggling) return;
    setToggling(true);
    try {
      await messageApi.modify({ id, enabled: next });
      toast.success(next ? '已启用' : '已停用', next ? undefined : '停用后这条消息不会再投递');
      detail.reload();
    } catch (reason) {
      toast.error(errorMessage(reason));
    } finally {
      setToggling(false);
    }
  };

  /* ---------- 编辑基础信息 ---------- */
  const [baseOpen, setBaseOpen] = useState(false);
  const [baseDraft, setBaseDraft] = useState({
    eventCode: '',
    name: '',
    eventSourceId: '',
    categoryId: '',
    eventGroupId: '',
    persisted: true,
    simEnabled: true,
    remark: '',
  });
  const [baseError, setBaseError] = useState<string | null>(null);
  const [baseSaving, setBaseSaving] = useState(false);
  const openBaseEdit = () => {
    if (!message) return;
    setBaseDraft({
      eventCode: String(message.eventCode ?? ''),
      name: String(message.name ?? ''),
      eventSourceId: String(message.eventSourceId ?? ''),
      categoryId: String(message.categoryId ?? ''),
      eventGroupId: message.eventGroupId ? String(message.eventGroupId) : '',
      persisted: message.persisted !== false,
      simEnabled: message.simEnabled !== false,
      remark: String(message.remark ?? ''),
    });
    setBaseError(null);
    setBaseOpen(true);
  };
  const saveBase = async () => {
    if (!message || baseSaving) return;
    if (!baseDraft.eventCode.trim()) {
      setBaseError('请填写事件编码');
      return;
    }
    if (!baseDraft.name.trim()) {
      setBaseError('请填写名称');
      return;
    }
    if (!baseDraft.eventSourceId) {
      setBaseError('请选择事件来源');
      return;
    }
    if (!baseDraft.categoryId) {
      setBaseError('请选择消息分类');
      return;
    }
    setBaseError(null);
    setBaseSaving(true);
    try {
      await messageApi.modify({
        id,
        eventCode: baseDraft.eventCode.trim(),
        name: baseDraft.name.trim(),
        eventSourceId: baseDraft.eventSourceId,
        categoryId: baseDraft.categoryId,
        // 事件分组可空：传 null 表示清空
        eventGroupId: baseDraft.eventGroupId || null,
        persisted: baseDraft.persisted,
        simEnabled: baseDraft.simEnabled,
        remark: baseDraft.remark,
      });
      toast.success('已保存');
      setBaseOpen(false);
      detail.reload();
    } catch (reason) {
      setBaseError(errorMessage(reason));
    } finally {
      setBaseSaving(false);
    }
  };

  /* ---------- 模板编辑 ---------- */
  const [templateEdit, setTemplateEdit] = useState<{ key: TemplateKey; value: string } | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [templateSaving, setTemplateSaving] = useState(false);
  const openTemplateEdit = (key: TemplateKey) => {
    if (!message) return;
    const current = message[key];
    setTemplateEdit({ key, value: current === undefined || current === null ? '' : String(current) });
    setTemplateError(null);
  };
  const saveTemplate = async () => {
    if (!templateEdit || templateSaving) return;
    const text = templateEdit.value;
    const error =
      templateEdit.key === 'extTemplate' ? validateJsonTemplate(text) : validateTemplate(text);
    if (error) {
      setTemplateError(error);
      return;
    }
    setTemplateError(null);
    setTemplateSaving(true);
    try {
      await messageApi.modify({ id, [templateEdit.key]: text.trim() === '' ? null : text });
      toast.success('模板已保存', '立即生效，新投递会按新模板渲染');
      setTemplateEdit(null);
      detail.reload();
    } catch (reason) {
      setTemplateError(errorMessage(reason));
    } finally {
      setTemplateSaving(false);
    }
  };

  if (!id) {
    return <EmptyState title="缺少消息 ID" description="请从消息定义列表进入。" />;
  }
  if (detail.error && !message) {
    return (
      <div className="flex flex-col gap-3">
        <BackToMessages onBack={() => navigate('/message')} />
        <ErrorBlock error={detail.error} onRetry={detail.reload} title="消息详情读取失败" />
      </div>
    );
  }
  if (!message) {
    return (
      <div className="flex flex-col gap-3">
        <BackToMessages onBack={() => navigate('/message')} />
        <LoadingBlock label="正在加载消息详情…" />
      </div>
    );
  }

  const sourceOption = refOptions['event-source'];
  const categoryOption = refOptions['message-category'];
  const groupOption = refOptions['event-group'];
  const eventSourceId = String(message.eventSourceId ?? '');
  const categoryId = String(message.categoryId ?? '');
  const eventGroupId = message.eventGroupId ? String(message.eventGroupId) : '';
  const sourceLabel = sourceOption?.labels.get(eventSourceId) ?? (eventSourceId ? `#${eventSourceId}` : '');
  const categoryLabel = categoryOption?.labels.get(categoryId) ?? (categoryId ? `#${categoryId}` : '');
  const groupLabel = eventGroupId ? groupOption?.labels.get(eventGroupId) ?? `#${eventGroupId}` : '';

  const enabled = message.enabled !== false;
  const title = String(message.name || message.eventCode || '消息详情');
  const eventCode = String(message.eventCode ?? '');
  const titleTemplate = String(message.titleTemplate ?? '');
  const contentTemplate = String(message.contentTemplate ?? '');
  const extTemplate = String(message.extTemplate ?? '');
  const hasTitle = titleTemplate.trim() !== '';
  const hasContent = contentTemplate.trim() !== '';
  const hasExt = extTemplate.trim() !== '';
  const templateOk = hasTitle || hasContent;

  const summaryCount = summary?.count ?? 0;
  const summaryChannels = summary?.channels ?? [];
  const summaryCategories = summary?.categoryNames ?? [];
  const deliverable = enabled && summaryCount > 0 && (summary?.hasAvailableChannel ?? false);
  const healthTone = deliverable ? 'success' : enabled ? 'warn' : 'neutral';
  const healthLabel = deliverable
    ? '可正常投递'
    : !enabled
      ? '已停用'
      : summaryCount === 0
        ? '不会投递：未配置接收目标'
        : '不会投递：无可用渠道';

  const configLoading = bundle.loading && bundle.data.messages.length === 0;

  const tabItems: TabItem<DetailTab>[] = [
    { key: 'overview', label: '概览', children: <OverviewTab msg={message} /> },
    {
      key: 'template',
      label: '内容模板',
      children: (
        <div className="flex flex-col gap-3">
          {TEMPLATE_PANELS.map((panel) => {
            const value = String(message[panel.key] ?? '');
            const configured = value.trim() !== '';
            return (
              <Panel
                key={panel.key}
                title={
                  <span className="inline-flex items-center gap-2">
                    {panel.title}
                    <Badge tone={configured ? 'accent' : 'neutral'}>{configured ? '已配置' : '未配置'}</Badge>
                  </span>
                }
                actions={
                  <Button size="xs" icon={<Pencil size={12} />} onClick={() => openTemplateEdit(panel.key)}>
                    编辑
                  </Button>
                }
              >
                {configured ? (
                  <pre className="msg-text-view whitespace-pre-wrap break-words rounded-md border border-line bg-sunken px-3 py-2 font-mono text-[12.5px] leading-5 text-ink">
                    {value}
                  </pre>
                ) : (
                  <p className="rounded-md border border-dashed border-line px-3 py-2 text-[12.5px] text-muted">
                    未配置（NULL）— {panel.key === 'extTemplate' ? '留空表示不追加附加内容。' : '留空时使用发布方给的内容。'}
                  </p>
                )}
                <p className="mt-2 text-[11.5px] leading-4 text-muted">{panel.hint}</p>
              </Panel>
            );
          })}
          <Hint tone="neutral">
            模板编辑保存后就在当前页；P1 会增加示例渲染与试发。模板语法沿用现有表单说明：<code>{'{{var}}'}</code> /{' '}
            <code>{'${var}'}</code> / <code>{'{{var:filter}}'}</code>。
          </Hint>
        </div>
      ),
    },
    {
      key: 'targets',
      label: (
        <span className="inline-flex items-center gap-1.5">
          接收目标
          {summary ? (
            <span className="tnum rounded bg-sunken px-1 text-[11px] leading-[16px] text-muted">{summaryCount}</span>
          ) : null}
        </span>
      ),
      children: <MessageTargetPage fixedMessageId={id} />,
    },
    {
      key: 'delivery',
      label: '投递记录',
      children: (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
            <span>仅显示这条消息的投递记录</span>
            <button
              type="button"
              className="inline-flex items-center gap-1 text-accent hover:underline"
              onClick={() => navigate(`/delivery?messageId=${encodeURIComponent(id)}`)}
            >
              在投递记录中查看全部 <ArrowRight size={12} />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <DeliveryPage fixedFilters={{ messageId: id }} />
          </div>
        </div>
      ),
    },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <BackToMessages onBack={() => navigate('/message')} />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-[21px] leading-tight font-semibold tracking-[-0.015em] text-ink" title={title}>
              {title}
            </h1>
            {eventCode ? (
              <span
                className="rounded-md border border-line bg-sunken px-1.5 py-0.5 font-mono text-[11.5px] leading-4 text-muted"
                title="事件编码"
              >
                {eventCode}
              </span>
            ) : null}
            {sourceLabel ? <Badge tone="info">{sourceLabel}</Badge> : null}
            {categoryLabel ? <Badge tone="accent">{categoryLabel}</Badge> : null}
            {groupLabel ? <Badge tone="neutral">{groupLabel}</Badge> : null}
            {!enabled ? <Badge tone="warn">已停用</Badge> : null}
          </div>
          <p className="mt-1 text-[11.5px] text-muted">
            ID <span className="font-mono">{String(message.id)}</span>
            {message.updateMs ? ` · 更新于 ${formatMs(message.updateMs as string)}` : ''}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-soft">
            启用
            <Switch
              size="sm"
              checked={enabled}
              disabled={toggling}
              ariaLabel="启用这条消息"
              onText="启用"
              offText="停用"
              onChange={toggleEnabled}
            />
          </span>
          <Button icon={<Pencil size={14} />} onClick={openBaseEdit}>
            编辑基础信息
          </Button>
          <Button icon={<Send size={14} />} onClick={() => setTab('delivery')}>
            查看投递记录
          </Button>
        </div>
      </div>

      <Tabs<DetailTab>
        items={tabItems}
        value={tab}
        onChange={setTab}
        ariaLabel="消息详情"
        className="min-h-0 flex-1"
        panelClassName="flex min-h-0 flex-1 flex-col"
      />

      {/* 编辑基础信息 */}
      <Modal
        open={baseOpen}
        title="编辑基础信息"
        onClose={() => setBaseOpen(false)}
        width="max-w-[640px]"
        footer={
          <>
            <Button onClick={() => setBaseOpen(false)} disabled={baseSaving}>
              取消
            </Button>
            <Button variant="primary" loading={baseSaving} onClick={saveBase}>
              保存
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="事件编码" required>
            <Input
              value={baseDraft.eventCode}
              maxLength={50}
              onChange={(event) => setBaseDraft({ ...baseDraft, eventCode: event.target.value })}
            />
          </Field>
          <Field label="名称" required>
            <Input
              value={baseDraft.name}
              maxLength={50}
              onChange={(event) => setBaseDraft({ ...baseDraft, name: event.target.value })}
            />
          </Field>
          <Field label="事件来源" required>
            <Select
              value={baseDraft.eventSourceId}
              placeholder="请选择事件来源"
              onChange={(event) =>
                setBaseDraft({ ...baseDraft, eventSourceId: event.target.value, eventGroupId: '' })
              }
            >
              {(sourceOption?.options ?? []).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="消息分类" required>
            <Select
              value={baseDraft.categoryId}
              placeholder="请选择消息分类"
              onChange={(event) => setBaseDraft({ ...baseDraft, categoryId: event.target.value })}
            >
              {(categoryOption?.options ?? []).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="事件分组" hint="可选：按事件来源下的事件分组归类，留空表示未分组">
            <Select
              value={baseDraft.eventGroupId}
              placeholder="未分组"
              onChange={(event) => setBaseDraft({ ...baseDraft, eventGroupId: event.target.value })}
            >
              {Array.from(groupOption?.byId.values() ?? [])
                .filter(
                  (row) =>
                    !baseDraft.eventSourceId || String(row.eventSourceId) === baseDraft.eventSourceId,
                )
                .map((row) => {
                  const groupId = String(row.id);
                  return (
                    <option key={groupId} value={groupId}>
                      {groupOption?.labels.get(groupId) ?? groupId}
                    </option>
                  );
                })}
            </Select>
          </Field>
          <Field label="备注">
            <Input
              value={baseDraft.remark}
              maxLength={50}
              onChange={(event) => setBaseDraft({ ...baseDraft, remark: event.target.value })}
            />
          </Field>
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-sunken/60 px-3 py-2.5">
            <label className="flex items-center justify-between gap-2 text-[12.5px] text-ink-soft">
              <span>持久化</span>
              <Switch
                size="sm"
                checked={baseDraft.persisted}
                ariaLabel="持久化"
                onText="是"
                offText="否"
                onChange={(next) => setBaseDraft({ ...baseDraft, persisted: next })}
              />
            </label>
            <p className="text-[11.5px] leading-4 text-muted">不保存时不会留下投递记录，出问题只能查日志。</p>
          </div>
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-sunken/60 px-3 py-2.5">
            <label className="flex items-center justify-between gap-2 text-[12.5px] text-ink-soft">
              <span>允许模拟</span>
              <Switch
                size="sm"
                checked={baseDraft.simEnabled}
                ariaLabel="允许模拟"
                onText="允许"
                offText="禁止"
                onChange={(next) => setBaseDraft({ ...baseDraft, simEnabled: next })}
              />
            </label>
            <p className="text-[11.5px] leading-4 text-muted">
              关闭后带 simulated=true 的通知在投递前被丢弃，不会上大屏。
            </p>
          </div>
        </div>
        {baseError ? (
          <div className="mt-3">
            <Hint tone="danger">{baseError}</Hint>
          </div>
        ) : null}
      </Modal>

      {/* 编辑单个模板 */}
      <Modal
        open={templateEdit !== null}
        title={
          templateEdit
            ? `编辑${TEMPLATE_PANELS.find((panel) => panel.key === templateEdit.key)?.title ?? '模板'}`
            : '编辑模板'
        }
        onClose={() => setTemplateEdit(null)}
        width="max-w-[720px]"
        footer={
          <>
            <Button onClick={() => setTemplateEdit(null)} disabled={templateSaving}>
              取消
            </Button>
            <Button variant="primary" loading={templateSaving} onClick={saveTemplate}>
              保存
            </Button>
          </>
        }
      >
        {templateEdit ? (
          <div className="flex flex-col gap-2">
            <Textarea
              rows={templateEdit.key === 'extTemplate' ? 6 : 8}
              value={templateEdit.value}
              placeholder={TEMPLATE_PANELS.find((panel) => panel.key === templateEdit.key)?.placeholder}
              onChange={(event) =>
                setTemplateEdit({ ...templateEdit, value: event.target.value })
              }
            />
            <p className="text-[11.5px] leading-4 text-muted">
              {TEMPLATE_PANELS.find((panel) => panel.key === templateEdit.key)?.hint}
            </p>
            {templateError ? <Hint tone="danger">{templateError}</Hint> : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );

  /* ---------- 概览 tab 的 JSX（放函数里，随渲染拿到上面的数据） ---------- */
  function OverviewTab({ msg }: { msg: Row }) {
    return (
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Panel title="基本信息">
            <dl className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12.5px]">
              <InfoRow label="事件编码">
                <span className="font-mono">{eventCode || '—'}</span>
              </InfoRow>
              <InfoRow label="名称">{title}</InfoRow>
              <InfoRow label="事件来源">{sourceLabel || '—'}</InfoRow>
              <InfoRow label="事件分组">{groupLabel || '—'}</InfoRow>
              <InfoRow label="消息分类">{categoryLabel || '—'}</InfoRow>
              <InfoRow label="持久化">{msg.persisted !== false ? '是' : '否'}</InfoRow>
              <InfoRow label="允许模拟">{msg.simEnabled !== false ? '允许' : '禁止'}</InfoRow>
              <InfoRow label="备注">{orDash(msg.remark as string)}</InfoRow>
            </dl>
          </Panel>

          <Panel
            title="配置体检"
            actions={<Badge tone={healthTone}>{healthLabel}</Badge>}
          >
            {configLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                <HealthItem
                  ok={summaryCount > 0}
                  title="接收目标"
                  text={
                    summaryCount > 0
                      ? `${summaryCount} 条规则 · 类别：${summaryCategories.join('、') || '—'}`
                      : '未配置接收目标'
                  }
                  actionLabel="查看"
                  onAction={() => setTab('targets')}
                />
                <HealthItem
                  ok={summaryChannels.length > 0}
                  title="投递渠道"
                  text={
                    summaryChannels.length > 0
                      ? summaryChannels.map((channel) => channel.name).join('、')
                      : summaryCount === 0
                        ? '配置接收目标后再看'
                        : '无可用渠道（目标未指定渠道，目标类别也没有默认渠道）'
                  }
                  actionLabel="查看"
                  onAction={() => setTab('targets')}
                />
                <HealthItem
                  ok={templateOk}
                  title="内容模板"
                  text={`标题 / 内容 / 附加：${[hasTitle ? '已配置' : '未配置', hasContent ? '已配置' : '未配置', hasExt ? '已配置' : '未配置'].join(' / ')}`}
                  actionLabel="查看"
                  onAction={() => setTab('template')}
                />
              </ul>
            )}
          </Panel>
        </div>

        <Panel
          title="最近投递"
          description={recent.data ? `共 ${recent.data.total} 条` : undefined}
          actions={
            <button
              type="button"
              className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline"
              onClick={() => setTab('delivery')}
            >
              全部投递记录 <ArrowRight size={12} />
            </button>
          }
        >
          {recent.error && !recent.data ? (
            <ErrorBlock error={recent.error} onRetry={recent.reload} title="最近投递读取失败" />
          ) : !recent.data ? (
            <Skeleton className="h-20 w-full" />
          ) : recent.data.list.length === 0 ? (
            <EmptyState title="这条消息还没有投递记录" className="py-6" />
          ) : (
            <div className="overflow-hidden rounded-lg border border-line">
              <table className="w-full table-fixed border-separate border-spacing-0 text-[12.5px]">
                <thead>
                  <tr className="bg-sunken text-left text-[11.5px] text-muted">
                    <th className="w-[170px] px-2.5 py-1.5 font-medium">业务触发时间</th>
                    <th className="px-2.5 py-1.5 font-medium">标题</th>
                    <th className="w-[100px] px-2.5 py-1.5 font-medium">投递状态</th>
                    <th className="w-[76px] px-2.5 py-1.5 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.data.list.map((row) => (
                    <tr key={row.id} className="border-t border-line align-middle">
                      <td className="px-2.5 py-2 font-mono text-[11.5px] whitespace-nowrap text-muted">
                        {formatMs(row.businessTriggerMs)}
                      </td>
                      <td className="px-2.5 py-2">
                        <span className="block truncate text-ink" title={row.title}>
                          {row.title || '—'}
                        </span>
                      </td>
                      <td className="px-2.5 py-2">
                        <DicStatusTag dic={deliverStatusDic} value={row.deliverStatus} />
                      </td>
                      <td className="px-2.5 py-2">
                        <button
                          type="button"
                          className="text-[12.5px] font-medium text-accent hover:underline"
                          onClick={() => navigate(`/delivery?open=${encodeURIComponent(row.id)}`)}
                        >
                          查看链路
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    );
  }
}

function BackToMessages({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="inline-flex w-fit items-center gap-1 text-[12.5px] font-medium text-accent hover:underline"
    >
      <ArrowLeft size={14} /> 消息定义
    </button>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </>
  );
}

function HealthItem({
  ok,
  title,
  text,
  actionLabel,
  onAction,
}: {
  ok: boolean;
  title: string;
  text: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <li className="flex items-start gap-2 py-2.5 first:pt-0 last:pb-0">
      <span
        aria-hidden
        className={
          ok ? 'mt-[5px] size-2 shrink-0 rounded-full bg-success' : 'mt-[5px] size-2 shrink-0 rounded-full bg-danger'
        }
      />
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 break-words text-[11.5px] text-muted">{text}</p>
      </div>
      <button
        type="button"
        className="shrink-0 text-[12px] font-medium text-accent hover:underline"
        onClick={onAction}
      >
        {actionLabel}
      </button>
    </li>
  );
}
