/**
 * # 消息定义列表（挂在「消息定义」菜单上的包装页）
 *
 * 在通用 EntityPage 之上补三件事：
 * 1. 两列摘要——「接收目标」与「投递渠道」：来自配置快照的前端聚合（`lib/msg-config.ts`），
 *    进列表就能看出哪条消息没配目标、哪条消息解析不出可用渠道；
 * 2. 行点击 → 消息详情（`/message/:id`）；
 * 3. 新增成功后直达详情的「接收目标」tab（新建消息后的下一步就是配目标）。
 */
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge } from '@/components/ui/primitives';
import type { ColumnsType } from '@/components/table-types';
import type { Row as MsgRow } from '@/api/types';
import { entityOf } from '@/entities';
import { buildConfigInsights, useMsgConfigBundle, type MessageTargetSummary } from '@/lib/msg-config';
import EntityPage from './EntityPage';

const MESSAGE_ENTITY = entityOf('message')!;

export default function MessageListPage() {
  const navigate = useNavigate();
  const bundle = useMsgConfigBundle();
  const insights = useMemo(() => buildConfigInsights(bundle.data), [bundle.data]);
  const initialLoading = bundle.loading && bundle.data.messages.length === 0;
  const initialFailed = bundle.data.failed && bundle.data.messages.length === 0;

  const extraColumns = useMemo<{ inline: ColumnsType<MsgRow> }>(
    () => ({
      inline: [
        {
          title: '接收目标',
          key: 'targetSummary',
          width: 190,
          render: (_: unknown, record: MsgRow) => (
            <TargetSummaryCell
              summary={insights.summaries.get(String(record.id))}
              loading={initialLoading}
              failed={initialFailed}
            />
          ),
        },
        {
          title: '投递渠道',
          key: 'channelSummary',
          width: 210,
          render: (_: unknown, record: MsgRow) => (
            <ChannelSummaryCell
              summary={insights.summaries.get(String(record.id))}
              loading={initialLoading}
              failed={initialFailed}
            />
          ),
        },
      ],
    }),
    [insights, initialLoading, initialFailed],
  );

  return (
    <EntityPage
      config={MESSAGE_ENTITY}
      extraColumns={extraColumns}
      onRowClick={(record) => navigate(`/message/${record.id}`)}
      onCreated={(record) => navigate(`/message/${record.id}?tab=targets`)}
    />
  );
}

function TargetSummaryCell({
  summary,
  loading,
  failed,
}: {
  summary?: MessageTargetSummary;
  loading: boolean;
  failed: boolean;
}) {
  if (!summary) {
    return <span className="text-muted">{loading ? '…' : failed ? '读取失败' : '—'}</span>;
  }
  if (summary.count === 0) {
    return (
      <span title="这条消息还没有配置接收目标，启用后也不会投递给任何人">
        <Badge tone="warn">未配置目标</Badge>
      </span>
    );
  }
  const categories = summary.categoryNames.join('、');
  return (
    <span className="block truncate text-[12.5px] text-ink" title={`${summary.count} 条规则 · ${categories}`}>
      <span className="tnum">{summary.count} 条</span>
      <span className="text-muted"> · {categories || '—'}</span>
    </span>
  );
}

function ChannelSummaryCell({
  summary,
  loading,
  failed,
}: {
  summary?: MessageTargetSummary;
  loading: boolean;
  failed: boolean;
}) {
  if (!summary) {
    return <span className="text-muted">{loading ? '…' : failed ? '读取失败' : '—'}</span>;
  }
  if (summary.count === 0) {
    return <span className="text-muted">—</span>;
  }
  if (!summary.hasAvailableChannel) {
    return (
      <span title="目标没有显式渠道，目标类别也没有可用的默认渠道">
        <Badge tone="danger">无可用渠道</Badge>
      </span>
    );
  }
  const names = summary.channels.map((channel) => channel.name);
  const shown = names.slice(0, 2);
  const rest = names.length - shown.length;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1" title={names.join('、')}>
      {shown.map((name) => (
        <Badge key={name} tone="neutral" className="max-w-[92px]">
          <span className="truncate">{name}</span>
        </Badge>
      ))}
      {rest > 0 ? <span className="text-[11.5px] text-muted">+{rest}</span> : null}
    </span>
  );
}
