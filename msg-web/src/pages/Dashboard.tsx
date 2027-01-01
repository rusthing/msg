/**
 * # 工作台（默认首页 `/`）
 *
 * 回答顺序：**运行健康 → 待处理 → 配置资产 → 链路示意**。
 *
 * - 运行健康 4 张卡：近 24 小时投递、全部失败（24h）、未处理死信、配置体检项。
 *   口径一律按「业务触发时间」近 24 小时，并排除模拟消息（`simulated=false`）。
 * - 待处理：未处理死信按原消息主题聚合（附主要原因与最近进入时间）、近 24 小时全部失败的投递、
 *   四条前端可算的配置体检规则。
 * - 每个区块独立取数：单块接口失败只在该块显示「加载失败 · 重试」，不影响其它区块；
 *   无某张表查询权限的区块显示「无权查看」而不是整页拦截（工作台没有独立权限 URN）。
 *
 * 所有指标都走现有查询接口（`/msg/delivery/search/page` 的动态条件 + 各表 `/list`），
 * 不新增后端统计接口；配置类表量级在百条以内，前端一次拉全后聚合。
 */
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, RefreshCw, Send, CircleX, Stethoscope, TriangleAlert } from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  Panel,
  Skeleton,
  StatCard,
  StatCardRow,
} from '@/components/ui/primitives';
import { DicStatusTag } from '@/components/ui/DicStatusTag';
import { useAuth } from '@/auth/AuthContext';
import { apiGetPage } from '@/api/client';
import type { MsgDeliveryVo } from '@/api/types';
import { deliverStatusDic } from '@/dic';
import { buildConfigInsights, useMsgConfigBundle } from '@/lib/msg-config';
import {
  DEAD_AGGREGATE_LIMIT,
  deadSubjectShortName,
  loadDeadOverview,
  type DeadOverview,
} from '@/lib/dead-letter-overview';
import { useAsync } from '@/lib/useAsync';
import { formatMs, shortId } from '@/lib/format';

const DAY_MS = 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------ 数据加载 */

interface LiveInfo {
  /** 24h 内非模拟投递数 */
  total: number;
  /** 24h 内全部失败的投递数 */
  failed: number;
  /** 统计窗口起点（毫秒） */
  since: number;
  /** 本次取数完成时间（毫秒） */
  checkedAt: number;
}

async function loadLive(): Promise<LiveInfo> {
  const since = Date.now() - DAY_MS;
  const base = {
    simulated: false,
    'business_trigger_ms-op': 'ge',
    'business_trigger_ms-0': String(since),
    _page: 1,
    _size: 1,
  };
  const [all, failed] = await Promise.all([
    apiGetPage('/msg/delivery/search/page', base),
    apiGetPage('/msg/delivery/search/page', { ...base, deliver_status: 3 }),
  ]);
  return {
    total: Number(all.total),
    failed: Number(failed.total),
    since,
    checkedAt: Date.now(),
  };
}

interface FailedInfo {
  total: number;
  list: MsgDeliveryVo[];
}

async function loadFailedRecent(): Promise<FailedInfo> {
  const page = await apiGetPage<MsgDeliveryVo>('/msg/delivery/search/page', {
    deliver_status: 3,
    simulated: false,
    'business_trigger_ms-op': 'ge',
    'business_trigger_ms-0': String(Date.now() - DAY_MS),
    _page: 1,
    _size: 5,
    _orderBy: 'business_trigger_ms:desc',
  });
  return { total: Number(page.total), list: page.list };
}

/* ------------------------------------------------------------ 小工具 */

function firstLine(text: string | undefined): string {
  if (!text) return '';
  const line = text.split(/\r?\n/)[0] ?? '';
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

/* ------------------------------------------------------------ 页面 */

export default function Dashboard() {
  const navigate = useNavigate();
  const { hasPerm, authzFresh } = useAuth();
  const canDelivery = hasPerm('GET:/msg/delivery/search/page');
  const canDead = hasPerm('GET:/msg/dead-letter/page');
  const canMessage = hasPerm('GET:/msg/message/page');
  const canTarget = hasPerm('GET:/msg/message-target/page');
  const canCategory = hasPerm('GET:/msg/target-category/page');
  const canChannel = hasPerm('GET:/msg/channel/page');
  const canCategoryChannel = hasPerm('GET:/msg/target-category-channel/page');
  const canSource = hasPerm('GET:/msg/event-source/page');
  const canMessageCategory = hasPerm('GET:/msg/message-category/page');
  const canConfigHealth =
    canMessage && canTarget && canCategory && canChannel && canCategoryChannel;

  const live = useAsync<LiveInfo | null>(
    () => (canDelivery ? loadLive() : Promise.resolve(null)),
    [canDelivery],
    null,
    'msg-workbench-live',
    { enabled: authzFresh && canDelivery },
  );
  const dead = useAsync<DeadOverview | null>(
    () => (canDead ? loadDeadOverview() : Promise.resolve(null)),
    [canDead],
    null,
    'msg-workbench-dead-letters',
    { enabled: authzFresh && canDead },
  );
  const failed = useAsync<FailedInfo | null>(
    () => (canDelivery ? loadFailedRecent() : Promise.resolve(null)),
    [canDelivery],
    null,
    'msg-workbench-failed-recent',
    { enabled: authzFresh && canDelivery },
  );
  const config = useMsgConfigBundle();
  const insights = useMemo(() => buildConfigInsights(config.data), [config.data]);

  const reloadAll = () => {
    if (canDelivery) {
      live.reload();
      failed.reload();
    }
    if (canDead) dead.reload();
    config.reload();
  };
  const anyLoading = live.loading || dead.loading || failed.loading || config.loading;

  if (!authzFresh) {
    return <LoadingBlock label="正在校验当前账号权限…" />;
  }

  const health = insights.health;
  const deadGroups = dead.data?.groups ?? [];
  const deadFooter = dead.data
    ? deadGroups.length > 0
      ? `${deadGroups.map((group) => `${deadSubjectShortName(group.subject)} ${group.count}`).join(' · ')}${
          dead.data.simulated > 0 ? `（含模拟 ${dead.data.simulated}）` : ''
        }`
      : '没有未处理的死信'
    : dead.error
      ? '加载失败 · 点击重试'
      : '加载中…';

  return (
    <div className="flex flex-col gap-4 pb-4">
      <PageHeader
        title="工作台"
        subtitle={
          live.data
            ? `消息中心运行状态与待办 · 统计排除模拟消息（simulated=true）· 数据时间 ${formatMs(live.data.checkedAt)}`
            : '消息中心运行状态与待办 · 统计排除模拟消息（simulated=true）'
        }
        actions={
          <Button icon={<RefreshCw size={14} />} loading={anyLoading} onClick={reloadAll}>
            刷新
          </Button>
        }
      />

      {/* 运行健康 */}
      <StatCardRow storageKey="msg-workbench-health" title="运行健康">
        {canDelivery ? (
          live.error && !live.data ? (
            <StatCard
              label="近 24 小时投递"
              value="--"
              footer={
                <button type="button" className="text-danger hover:underline" onClick={live.reload}>
                  加载失败 · 重试
                </button>
              }
            />
          ) : (
            <StatCard
              label="近 24 小时投递"
              value={live.data ? live.data.total.toLocaleString('zh-CN') : '…'}
              icon={<Send size={40} />}
              footer="已排除模拟消息"
            />
          )
        ) : (
          <StatCard label="近 24 小时投递" value="--" footer="无权查看投递记录" />
        )}

        {canDelivery ? (
          live.error && !live.data ? (
            <StatCard
              label="全部失败（24h）"
              value="--"
              footer={
                <button type="button" className="text-danger hover:underline" onClick={live.reload}>
                  加载失败 · 重试
                </button>
              }
            />
          ) : (
            <StatCard
              label="全部失败（24h）"
              value={live.data ? live.data.failed.toLocaleString('zh-CN') : '…'}
              accent={live.data && live.data.failed > 0 ? 'danger' : 'default'}
              icon={<CircleX size={40} />}
              footer="投递状态 = 全部失败"
            />
          )
        ) : (
          <StatCard label="全部失败（24h）" value="--" footer="无权查看投递记录" />
        )}

        {canDead ? (
          <StatCard
            label="未处理死信"
            value={dead.data ? dead.data.total.toLocaleString('zh-CN') : dead.error ? '--' : '…'}
            accent={dead.data && dead.data.total > 0 ? 'danger' : 'default'}
            icon={<TriangleAlert size={40} />}
            footer={
              dead.error && !dead.data ? (
                <button type="button" className="text-danger hover:underline" onClick={dead.reload}>
                  加载失败 · 重试
                </button>
              ) : (
                deadFooter
              )
            }
          />
        ) : (
          <StatCard label="未处理死信" value="--" footer="无权查看死信" />
        )}

        {canConfigHealth ? (
          <StatCard
            label="配置体检"
            value={config.loading && config.data.messages.length === 0 ? '…' : config.error ? '--' : health.issueCount}
            accent={health.issueCount > 0 ? 'warn' : 'default'}
            icon={<Stethoscope size={40} />}
            footer={
              config.error && config.data.messages.length === 0 ? (
                <button type="button" className="text-danger hover:underline" onClick={config.reload}>
                  加载失败 · 重试
                </button>
              ) : (
                `启用但无接收目标 ${health.issueCount} 条`
              )
            }
          />
        ) : (
          <StatCard label="配置体检" value="--" footer="无权查看消息/目标/渠道配置" />
        )}
      </StatCardRow>

      {/* 待处理 + 配置体检 */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Panel
          title="待处理"
          description="按影响排序"
          actions={
            <div className="flex flex-wrap items-center gap-3 text-[12px]">
              {canDead ? (
                <Link to="/dead-letter" className="inline-flex items-center gap-1 text-accent hover:underline">
                  死信全部 <ArrowRight size={12} />
                </Link>
              ) : null}
              {canDelivery ? (
                <Link to="/delivery" className="inline-flex items-center gap-1 text-accent hover:underline">
                  投递记录 <ArrowRight size={12} />
                </Link>
              ) : null}
            </div>
          }
        >
          <div className="flex flex-col gap-4">
            {/* 未处理死信 */}
            <section aria-label="未处理死信">
              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-[13px] font-semibold text-ink">未处理死信</h3>
                {canDead && dead.data ? (
                  <Badge tone={dead.data.total > 0 ? 'danger' : 'neutral'}>{dead.data.total}</Badge>
                ) : null}
              </div>
              {!canDead ? (
                <p className="rounded-lg border border-line bg-sunken px-3 py-4 text-[12.5px] text-muted">
                  当前账号没有死信的查询权限，无权查看。
                </p>
              ) : dead.error && !dead.data ? (
                <ErrorBlock error={dead.error} onRetry={dead.reload} title="未处理死信读取失败" />
              ) : !dead.data ? (
                <div className="flex flex-col gap-2">
                  <Skeleton className="h-7 w-full" />
                  <Skeleton className="h-7 w-full" />
                </div>
              ) : deadGroups.length === 0 ? (
                <EmptyState title="没有未处理的死信" className="py-6" />
              ) : (
                <div className="overflow-hidden rounded-lg border border-line">
                  <table className="w-full table-fixed border-separate border-spacing-0 text-[12.5px]">
                    <thead>
                      <tr className="bg-sunken text-left text-[11.5px] text-muted">
                        <th className="w-[32%] px-2.5 py-1.5 font-medium">原消息主题</th>
                        <th className="px-2.5 py-1.5 font-medium">主要原因</th>
                        <th className="w-[72px] px-2.5 py-1.5 text-right font-medium">数量</th>
                        <th className="w-[148px] px-2.5 py-1.5 font-medium">最近进入</th>
                        <th className="w-[64px] px-2.5 py-1.5 font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deadGroups.map((group) => (
                        <tr key={group.subject} className="border-t border-line align-middle">
                          <td className="px-2.5 py-2">
                            <span className="block truncate font-mono text-[12px] text-ink" title={group.subject}>
                              {group.subject}
                            </span>
                          </td>
                          <td className="px-2.5 py-2">
                            <span
                              className="block truncate text-[12px] text-ink-soft"
                              title={group.latest?.reason ?? ''}
                            >
                              {firstLine(group.latest?.reason) || '—'}
                            </span>
                          </td>
                          <td className="tnum px-2.5 py-2 text-right font-semibold text-danger">{group.count}</td>
                          <td className="px-2.5 py-2 text-[12px] whitespace-nowrap text-muted">
                            {group.latest ? formatMs(group.latest.createMs) : '—'}
                          </td>
                          <td className="px-2.5 py-2">
                            <button
                              type="button"
                              className="text-[12.5px] font-medium text-accent hover:underline"
                              onClick={() =>
                                navigate(`/dead-letter?subject=${encodeURIComponent(group.subject)}`)
                              }
                            >
                              去处理
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {dead.data.truncated ? (
                    <p className="border-t border-line bg-sunken px-2.5 py-1.5 text-[11.5px] text-muted">
                      未处理死信共 {dead.data.total} 条，上表按最近 {DEAD_AGGREGATE_LIMIT} 条聚合，更早的记录请到死信页筛选查看。
                    </p>
                  ) : null}
                </div>
              )}
            </section>

            {/* 全部失败的投递 */}
            <section aria-label="全部失败的投递" className="border-t border-line pt-3">
              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-[13px] font-semibold text-ink">全部失败的投递</h3>
                {canDelivery && failed.data ? (
                  <Badge tone={failed.data.total > 0 ? 'danger' : 'success'}>{failed.data.total}</Badge>
                ) : null}
              </div>
              {!canDelivery ? (
                <p className="rounded-lg border border-line bg-sunken px-3 py-4 text-[12.5px] text-muted">
                  当前账号没有投递记录的查询权限，无权查看。
                </p>
              ) : failed.error && !failed.data ? (
                <ErrorBlock error={failed.error} onRetry={failed.reload} title="失败投递读取失败" />
              ) : !failed.data ? (
                <Skeleton className="h-16 w-full" />
              ) : failed.data.list.length === 0 ? (
                <p className="rounded-lg border border-dashed border-line px-3 py-4 text-[12.5px] text-muted">
                  近 24 小时没有「全部失败」的投递。
                </p>
              ) : (
                <div className="overflow-hidden rounded-lg border border-line">
                  <table className="w-full table-fixed border-separate border-spacing-0 text-[12.5px]">
                    <thead>
                      <tr className="bg-sunken text-left text-[11.5px] text-muted">
                        <th className="w-[148px] px-2.5 py-1.5 font-medium">业务触发时间</th>
                        <th className="px-2.5 py-1.5 font-medium">标题</th>
                        <th className="w-[90px] px-2.5 py-1.5 font-medium">状态</th>
                        <th className="w-[64px] px-2.5 py-1.5 font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {failed.data.list.map((row) => (
                        <tr key={row.id} className="border-t border-line align-middle">
                          <td className="px-2.5 py-2 font-mono text-[11.5px] whitespace-nowrap text-muted">
                            {formatMs(row.businessTriggerMs)}
                          </td>
                          <td className="px-2.5 py-2">
                            <span className="block truncate text-ink" title={row.title}>
                              {row.title || '—'}
                            </span>
                            <span className="block truncate font-mono text-[10.5px] text-muted" title={row.eventCode}>
                              {row.eventCode}
                            </span>
                          </td>
                          <td className="px-2.5 py-2">
                            <DicStatusTag dic={deliverStatusDic} value={row.deliverStatus} />
                          </td>
                          <td className="px-2.5 py-2">
                            <Link
                              to={`/delivery?open=${encodeURIComponent(row.id)}`}
                              className="text-[12.5px] font-medium text-accent hover:underline"
                            >
                              查看链路
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </Panel>

        <Panel title="配置体检" description="能算的缺口直接标出来">
          {!canConfigHealth ? (
            <p className="rounded-lg border border-line bg-sunken px-3 py-4 text-[12.5px] text-muted">
              当前账号没有消息 / 目标 / 渠道配置的查询权限，无权查看。
            </p>
          ) : config.error && config.data.messages.length === 0 ? (
            <ErrorBlock error={config.error} onRetry={config.reload} title="配置体检读取失败" />
          ) : config.loading && config.data.messages.length === 0 ? (
            <Skeleton className="h-32 w-full" />
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              <HealthRow
                ok={health.noTargetMessages.length === 0}
                title="启用但无接收目标"
                summary={
                  health.noTargetMessages.length > 0
                    ? `${health.noTargetMessages.length} 条：${health.noTargetMessages
                        .slice(0, 3)
                        .map((row) => String(row.name || row.eventCode || shortId(String(row.id))))
                        .join('、')}${health.noTargetMessages.length > 3 ? ` 等` : ''}`
                    : '0 条'
                }
                detail={
                  health.noTargetMessages.length > 0
                    ? health.noTargetMessages
                        .map((row) => `${String(row.name || row.eventCode || shortId(String(row.id)))}（${String(row.eventCode ?? '')}）`)
                        .join('\n')
                    : undefined
                }
                actionLabel="查看"
                onAction={() => navigate('/message')}
              />
              <HealthRow
                ok={health.targetsNoChannel.length === 0}
                title="目标没有可用渠道"
                summary={
                  health.targetsNoChannel.length > 0
                    ? `${health.targetsNoChannel.length} 条：${health.targetsNoChannel[0].reason}`
                    : '0 条'
                }
                detail={
                  health.targetsNoChannel.length > 0
                    ? health.targetsNoChannel
                        .map((item) => `${item.categoryName} · ${String(item.target.targetId || '全部目标')}：${item.reason}`)
                        .join('\n')
                    : undefined
                }
                actionLabel="查看"
                onAction={() => navigate('/message-target')}
              />
              <HealthRow
                ok={health.targetsDisabledChannel.length === 0}
                title="引用了已停用的渠道"
                summary={
                  health.targetsDisabledChannel.length > 0
                    ? `${health.targetsDisabledChannel.length} 条：${health.targetsDisabledChannel[0].reason}`
                    : '0 条'
                }
                detail={
                  health.targetsDisabledChannel.length > 0
                    ? health.targetsDisabledChannel
                        .map((item) => `${item.categoryName} · ${String(item.target.targetId || '全部目标')}：${item.reason}`)
                        .join('\n')
                    : undefined
                }
                actionLabel="查看"
                onAction={() => navigate('/message-target')}
              />
              <HealthRow
                ok={health.categoriesNoDefault.length === 0}
                title="目标类别没有默认渠道"
                summary={
                  health.categoriesNoDefault.length > 0
                    ? `${health.categoriesNoDefault.length} 个：${health.categoriesNoDefault
                        .map((item) => String(item.category.name || item.category.code))
                        .join('、')}`
                    : '0 个'
                }
                actionLabel="查看"
                onAction={() => navigate('/target-category-channel')}
              />
            </ul>
          )}
        </Panel>
      </div>

      {/* 配置资产 */}
      <Panel
        title="配置资产"
        description="现有配置量，点击进入对应列表"
        actions={
          config.data.failed ? (
            <Badge tone="warn">部分配置读取失败</Badge>
          ) : null
        }
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <AssetTile
            label="消息定义"
            count={canMessage ? config.data.messages.length : null}
            loading={config.loading && config.data.messages.length === 0}
            to="/message"
          />
          <AssetTile
            label="消息目标规则"
            count={canTarget ? config.data.targets.length : null}
            loading={config.loading && config.data.targets.length === 0}
            to="/message-target"
          />
          <AssetTile
            label="目标类别"
            count={canCategory ? config.data.categories.length : null}
            loading={config.loading && config.data.categories.length === 0}
            to="/target-category"
          />
          <AssetTile
            label="投递渠道"
            count={canChannel ? config.data.channels.length : null}
            loading={config.loading && config.data.channels.length === 0}
            to="/channel"
          />
          <AssetTile
            label="事件来源"
            count={canSource ? config.data.eventSources.length : null}
            loading={config.loading && config.data.eventSources.length === 0}
            to="/event-source"
          />
          <AssetTile
            label="消息分类"
            count={canMessageCategory ? config.data.messageCategories.length : null}
            loading={config.loading && config.data.messageCategories.length === 0}
            to="/message-category"
          />
        </div>
      </Panel>

      {/* 投递链路示意 */}
      <Panel title="投递链路" description="排查时的阅读顺序" actions={<span className="text-[11.5px] text-muted">点节点进入对应列表</span>}>
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12.5px]">
          {[
            { label: '消息定义', to: '/message' },
            { label: '投递记录', to: '/delivery' },
            { label: '投递目标', to: '/delivery-detail?tab=targets' },
            { label: '渠道任务', to: '/delivery-detail?tab=channels' },
            { label: '渠道日志', to: '/delivery-detail?tab=logs' },
            { label: '死信', to: '/dead-letter', danger: true },
          ].map((node, index, list) => (
            <li key={node.label} className="inline-flex items-center gap-2">
              <Link
                to={node.to}
                className={
                  node.danger
                    ? 'rounded-md border border-danger/25 bg-danger-soft px-2 py-1 text-danger hover:border-danger/45'
                    : 'rounded-md border border-line bg-sunken px-2 py-1 text-ink-soft hover:border-line-strong hover:text-ink'
                }
              >
                {node.label}
              </Link>
              {index < list.length - 1 ? <ArrowRight size={12} className="text-muted" aria-hidden /> : null}
            </li>
          ))}
        </ol>
        <p className="mt-2 text-[12px] leading-5 text-muted">
          排查顺序从前到后：先确认消息定义挂对了事件来源与目标类别，再看投递是否落库（没落库说明消息没进队列或幂等命中了），
          然后看目标与渠道任务是否展开，最后在渠道投递日志里看具体失败原因。投递记录点行可直接打开「投递链路」抽屉。
        </p>
      </Panel>
    </div>
  );
}

/* ------------------------------------------------------------ 局部组件 */

function HealthRow({
  ok,
  title,
  summary,
  detail,
  actionLabel,
  onAction,
}: {
  ok: boolean;
  title: string;
  summary: string;
  detail?: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <li className="flex items-start gap-2 py-2.5 first:pt-0 last:pb-0">
      <span
        aria-hidden
        className={ok ? 'mt-[5px] size-2 shrink-0 rounded-full bg-success' : 'mt-[5px] size-2 shrink-0 rounded-full bg-danger'}
      />
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 truncate text-[11.5px] text-muted" title={detail ?? summary}>
          {summary}
        </p>
      </div>
      <button type="button" className="shrink-0 text-[12px] font-medium text-accent hover:underline" onClick={onAction}>
        {actionLabel}
      </button>
    </li>
  );
}

function AssetTile({
  label,
  count,
  loading,
  to,
}: {
  label: string;
  count: number | null;
  loading: boolean;
  to: string;
}) {
  const value = count === null ? '--' : loading ? '…' : count.toLocaleString('zh-CN');
  return (
    <Link
      to={to}
      className="flex flex-col gap-1 rounded-lg border border-line bg-sunken/60 px-3 py-2.5 transition-colors hover:border-accent/40 hover:bg-surface"
    >
      <span className="tnum text-[20px] leading-none font-semibold text-ink">{value}</span>
      <span className="truncate text-[11.5px] text-muted">{label}</span>
    </Link>
  );
}
