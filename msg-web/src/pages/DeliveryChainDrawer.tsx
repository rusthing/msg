/**
 * # 投递链路抽屉
 *
 * 投递记录 → 投递目标 → 投递渠道任务 → 渠道投递日志 四层按真实父子关系排开，
 * 失败的那一层自动展开日志，不用再去四张表里按外键倒查。
 *
 * 数据全部走现有只读接口（`/list` 按外键过滤，与列表同权限）：
 * - 投递目标：`/msg/delivery-target/list?deliveryId=`
 * - 投递渠道任务：`/msg/delivery-channel/list?deliverTargetId=`
 * - 渠道投递日志：`/msg/delivery-channel-log/list?deliveryChannelId=`（展开时懒加载）
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, Copy, Send } from 'lucide-react';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  ErrorBlock,
  Hint,
  LoadingBlock,
  Skeleton,
} from '@/components/ui/primitives';
import { Drawer, useConfirm, useToast } from '@/components/ui/overlay';
import { DicStatusTag } from '@/components/ui/DicStatusTag';
import { crudOf } from '@/api/crud';
import { deliveryApi } from '@/api/delivery';
import { loadDirectory, type DirectoryEntry, type DirectoryKind } from '@/api/directory';
import type {
  Id,
  MsgDeliveryChannelLogVo,
  MsgDeliveryChannelVo,
  MsgDeliveryTargetVo,
  MsgDeliveryVo,
} from '@/api/types';
import {
  deliverChannelStatusDic,
  deliverStatusDic,
  deliverTargetStatusDic,
} from '@/dic';
import { useAsync } from '@/lib/useAsync';
import { buildConfigInsights, useMsgConfigBundle } from '@/lib/msg-config';
import { durationMs, errorMessage, formatMs, prettyJson, shortId } from '@/lib/format';

type DirectoryNameMaps = Partial<Record<DirectoryKind, Map<string, DirectoryEntry>>>;

interface TargetChain {
  target: MsgDeliveryTargetVo;
  channels: MsgDeliveryChannelVo[];
  error?: string;
}

async function loadChain(deliveryId: Id): Promise<TargetChain[]> {
  const targetApi = crudOf<MsgDeliveryTargetVo>('/msg/delivery-target');
  const channelApi = crudOf<MsgDeliveryChannelVo>('/msg/delivery-channel');
  const targets = await targetApi.list({ deliveryId });
  const sorted = [...targets].sort((a, b) => Number(a.createMs ?? 0) - Number(b.createMs ?? 0));
  return Promise.all(
    sorted.map(async (target) => {
      try {
        const channels = await channelApi.list({ deliverTargetId: target.id });
        channels.sort((a, b) => Number(a.createMs ?? 0) - Number(b.createMs ?? 0));
        return { target, channels };
      } catch (reason) {
        return { target, channels: [], error: errorMessage(reason) };
      }
    }),
  );
}

export interface DeliveryChainDrawerProps {
  delivery: MsgDeliveryVo | null;
  onClose: () => void;
  /** 再次投递成功后通知外层刷新列表 */
  onChanged?: () => void;
}

export function DeliveryChainDrawer({ delivery, onClose, onChanged }: DeliveryChainDrawerProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const bundle = useMsgConfigBundle();
  const insights = buildConfigInsights(bundle.data);

  const directory = useAsync<DirectoryNameMaps>(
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
    { enabled: delivery !== null },
  );

  const deliveryId = delivery ? String(delivery.id) : '';
  const [refreshKey, setRefreshKey] = useState(0);
  const chain = useAsync<TargetChain[]>(
    () => (deliveryId ? loadChain(deliveryId) : Promise.resolve([])),
    [deliveryId, refreshKey],
    [],
    'msg-delivery-chain-targets',
    { enabled: Boolean(deliveryId), keepPrevious: false },
  );

  const [payloadOpen, setPayloadOpen] = useState(false);
  const [redelivering, setRedelivering] = useState(false);

  const redeliver = async () => {
    if (!delivery || redelivering) return;
    const accepted = await confirm({
      title: '再次投递这条消息？',
      description:
        '按这条投递原来的目标和渠道重新发一遍：状态会回到「投递中」，已经成功的渠道也会再收到一次；渠道投递日志里会多一条「手工重投」。',
      confirmText: '再次投递',
    });
    if (!accepted) return;
    setRedelivering(true);
    try {
      const result = await deliveryApi.redeliver(delivery.id);
      toast.success(
        `已提交 ${result.publishedCount}/${result.taskCount} 路投递任务`,
        result.failedCount > 0 ? `其中 ${result.failedCount} 路发布失败` : undefined,
      );
      setRefreshKey((value) => value + 1);
      onChanged?.();
    } catch (reason) {
      toast.error(errorMessage(reason));
    } finally {
      setRedelivering(false);
    }
  };

  const categoryNameOf = (categoryId: string): string => {
    const category = insights.categoriesById.get(categoryId);
    return String(category?.name ?? '') || `类别 #${shortId(categoryId)}`;
  };

  const targetText = (target: MsgDeliveryTargetVo): string => {
    const categoryId = String(target.targetCategoryId);
    const category = insights.categoriesById.get(categoryId);
    const categoryName = categoryNameOf(categoryId);
    const targetId = String(target.targetId ?? '');
    if (!targetId) return `全部${categoryName}`;
    const code = String(category?.code ?? '');
    if (code === 'user' || code === 'role' || code === 'org') {
      const entry = directory.data[code]?.get(targetId);
      if (entry) return `${entry.label}（${targetId}）`;
    }
    return targetId;
  };

  const channelNameOf = (channelId: string): string => {
    const channel = insights.channelsById.get(channelId);
    return channel ? channel.name : `渠道 #${shortId(channelId)}`;
  };

  const channelTypeOf = (channelId: string): string => {
    return insights.channelsById.get(channelId)?.channelType ?? '';
  };

  if (!delivery) {
    return <Drawer open={false} title="投递链路" onClose={onClose} width="w-full max-w-[620px]">{null}</Drawer>;
  }

  const payloadText = [
    `标题：${delivery.title ?? ''}`,
    `内容：${delivery.content ?? ''}`,
    delivery.ext ? `附加内容：${delivery.ext}` : '',
    delivery.labels ? `路由标签：${delivery.labels}` : '',
    delivery.annotations ? `标注：${delivery.annotations}` : '',
    delivery.remark ? `备注：${delivery.remark}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <Drawer
      open
      title="投递链路"
      width="w-full max-w-[620px]"
      badge={<DicStatusTag dic={deliverStatusDic} value={delivery.deliverStatus} />}
      description={`投递 ${shortId(String(delivery.id))} · ${delivery.eventCode ?? ''}`}
      onClose={onClose}
      footer={
        <>
          <Button
            onClick={() => {
              onClose();
              navigate(`/message/${delivery.messageId}`);
            }}
          >
            查看该消息
          </Button>
          <Button
            variant="primary"
            icon={<Send size={14} />}
            loading={redelivering}
            onClick={() => void redeliver()}
          >
            再次投递
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* 摘要 */}
        <section className="rounded-lg border border-line bg-sunken/40 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words text-[13.5px] font-semibold text-ink">
                {delivery.title || '（无标题）'}
              </p>
              <p className="mt-0.5 font-mono text-[11.5px] text-muted">{delivery.eventCode}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {delivery.simulated ? <Badge tone="warn">模拟</Badge> : null}
              <DicStatusTag dic={deliverStatusDic} value={delivery.deliverStatus} />
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12px]">
            <div className="flex items-center gap-1.5">
              <dt className="text-muted">业务触发</dt>
              <dd className="font-mono text-ink">{formatMs(delivery.businessTriggerMs)}</dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-muted">接收时间</dt>
              <dd className="font-mono text-ink">{formatMs(delivery.receiveMs)}</dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-muted">接收延迟</dt>
              <dd className="font-mono text-ink">
                {durationMs(delivery.businessTriggerMs, delivery.receiveMs)}
              </dd>
            </div>
            <div className="flex min-w-0 items-center gap-1.5">
              <dt className="shrink-0 text-muted">投递 ID</dt>
              <dd className="flex min-w-0 items-center gap-1 font-mono text-ink">
                <span className="truncate" title={String(delivery.id)}>
                  {String(delivery.id)}
                </span>
                <CopyButton value={String(delivery.id)} label="复制投递 ID" />
              </dd>
            </div>
          </dl>
        </section>

        {/* 目标与渠道 */}
        <section>
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-ink">投递目标与渠道任务</h3>
            <span className="text-[11.5px] text-muted">
              {chain.loading ? '加载中…' : `${chain.data.length} 个目标`}
            </span>
          </div>
          {chain.error ? (
            <ErrorBlock error={chain.error} onRetry={chain.reload} title="投递目标读取失败" />
          ) : chain.loading && chain.data.length === 0 ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : chain.data.length === 0 ? (
            <EmptyState title="这条投递还没有展开目标" description="消息可能仍在队列里，或被目标规则过滤了。" className="py-6" />
          ) : (
            <div className="flex flex-col gap-2">
              {chain.data.map((item) => (
                <div key={String(item.target.id)} className="overflow-hidden rounded-lg border border-line">
                  <div className="flex items-center justify-between gap-2 border-b border-line bg-sunken/40 px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge tone="neutral">{categoryNameOf(String(item.target.targetCategoryId))}</Badge>
                      <span
                        className="truncate text-[12.5px] font-medium text-ink"
                        title={targetText(item.target)}
                      >
                        {targetText(item.target)}
                      </span>
                    </div>
                    <DicStatusTag dic={deliverTargetStatusDic} value={item.target.deliverTargetStatus} />
                  </div>
                  <div className="flex flex-col gap-1.5 p-2">
                    {item.error ? (
                      <Hint tone="danger">渠道任务读取失败：{item.error}</Hint>
                    ) : item.channels.length === 0 ? (
                      <p className="px-1 py-1.5 text-[12px] text-muted">这个目标没有展开出渠道任务。</p>
                    ) : (
                      item.channels.map((channel) => (
                        <ChannelTaskRow
                          key={String(channel.id)}
                          channel={channel}
                          channelName={channelNameOf(String(channel.channelId))}
                          channelType={channelTypeOf(String(channel.channelId))}
                          refreshKey={refreshKey}
                        />
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 原始负载 */}
        <section className="rounded-lg border border-line">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
              <Copy size={14} className="text-muted" aria-hidden />
              原始负载
            </div>
            <div className="flex items-center gap-2">
              <CopyButton value={payloadText} label="复制原始负载" />
              <button
                type="button"
                className="inline-flex items-center gap-1 text-[12px] text-accent hover:underline"
                onClick={() => setPayloadOpen((value) => !value)}
              >
                {payloadOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {payloadOpen ? '收起' : '展开'}
              </button>
            </div>
          </div>
          {payloadOpen ? (
            <div className="flex flex-col gap-2 border-t border-line px-3 py-3 text-[12px]">
              <PayloadBlock label="标题" value={delivery.title} />
              <PayloadBlock label="内容" value={delivery.content} />
              {delivery.labels ? <PayloadBlock label="路由标签" value={prettyJson(delivery.labels)} mono /> : null}
              {delivery.annotations ? (
                <PayloadBlock label="标注" value={prettyJson(delivery.annotations)} mono />
              ) : null}
              {delivery.ext ? <PayloadBlock label="附加内容" value={prettyJson(delivery.ext)} mono /> : null}
              {delivery.remark ? <PayloadBlock label="备注" value={delivery.remark} /> : null}
            </div>
          ) : null}
        </section>
      </div>
    </Drawer>
  );
}

function PayloadBlock({ label, value, mono }: { label: string; value?: string | null; mono?: boolean }) {
  if (!value) return null;
  return (
    <div>
      <p className="mb-1 text-[11.5px] text-muted">{label}</p>
      <pre
        className={
          mono
            ? 'max-h-[180px] overflow-auto rounded-md border border-line bg-sunken px-2.5 py-2 font-mono text-[11.5px] leading-5 whitespace-pre-wrap break-words text-ink'
            : 'rounded-md border border-line bg-sunken px-2.5 py-2 text-[12px] leading-5 whitespace-pre-wrap break-words text-ink'
        }
      >
        {value}
      </pre>
    </div>
  );
}

function ChannelTaskRow({
  channel,
  channelName,
  channelType,
  refreshKey,
}: {
  channel: MsgDeliveryChannelVo;
  channelName: string;
  channelType: string;
  refreshKey: number;
}) {
  const failed = channel.deliverChannelStatus === 2;
  const [expanded, setExpanded] = useState(failed);
  const logs = useAsync<MsgDeliveryChannelLogVo[]>(
    () =>
      crudOf<MsgDeliveryChannelLogVo>('/msg/delivery-channel-log').list({
        deliveryChannelId: channel.id,
      }),
    [channel.id, refreshKey],
    [],
    'msg-delivery-chain-logs',
    { enabled: expanded },
  );
  const rows = [...logs.data].sort((a, b) => Number(a.receiveMs ?? 0) - Number(b.receiveMs ?? 0));
  const address = channel.address ? String(channel.address) : '';

  return (
    <div className={failed ? 'rounded-md border border-danger/25 bg-surface' : 'rounded-md border border-line bg-surface'}>
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[12.5px] font-medium text-ink" title={channelName}>
              {channelName}
            </span>
            {channelType ? (
              <span className="rounded bg-sunken px-1 py-0.5 font-mono text-[10.5px] leading-none text-muted">
                {channelType}
              </span>
            ) : null}
            <DicStatusTag dic={deliverChannelStatusDic} value={channel.deliverChannelStatus} />
          </div>
          {address ? (
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted" title={address}>
              {address}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11.5px] text-accent hover:bg-accent-soft"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {expanded ? '收起日志' : `投递日志${failed ? '（失败）' : ''}`}
        </button>
      </div>

      {expanded ? (
        <div className="border-t border-line bg-sunken/40 px-2.5 py-2">
          {logs.error ? (
            <ErrorBlock error={logs.error} onRetry={logs.reload} title="渠道投递日志读取失败" />
          ) : logs.loading && rows.length === 0 ? (
            <LoadingBlock label="加载投递日志…" />
          ) : rows.length === 0 ? (
            <p className="py-1 text-[12px] text-muted">还没有投递日志（渠道消费者还没回写）。</p>
          ) : (
            <ol className="flex flex-col gap-1.5">
              {rows.map((log) => (
                <li key={String(log.id)} className="rounded-md border border-line bg-surface px-2.5 py-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11.5px] text-muted">{formatMs(log.receiveMs)}</span>
                      <DicStatusTag dic={deliverChannelStatusDic} value={log.deliverChannelStatus} />
                    </div>
                    <span className="font-mono text-[11.5px] text-muted">
                      耗时 {durationMs(log.receiveMs, log.finishMs)}
                    </span>
                  </div>
                  {log.detail ? (
                    <p className="mt-1 text-[11.5px] leading-5 whitespace-pre-wrap break-words text-ink-soft">
                      {log.detail}
                    </p>
                  ) : null}
                  {log.address ? (
                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted" title={String(log.address)}>
                      {String(log.address)}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null}
    </div>
  );
}

