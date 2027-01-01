/**
 * # 投递明细（合并页）
 *
 * 把原来三个平级菜单「投递目标 / 投递渠道任务 / 渠道投递日志」合成一个页面三张页签：
 * 排查一条投递时先看目标，再下钻到渠道任务和渠道日志，不必在左侧菜单里来回跳。
 *
 * - 页签在 URL：`?tab=targets|channels|logs`（默认 targets）；
 * - 每个页签按对应查询权限分别鉴权：没权限的页签不展示；全部无权时给出无权限提示；
 * - 页签标题带上行数（`/count` 接口，失败就不显示数字，不影响表格）。
 */
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { Tabs, type TabItem } from '@/components/ui/tabs';
import { Button, EmptyState, LoadingBlock } from '@/components/ui/primitives';
import { apiGet } from '@/api/client';
import { entityOf } from '@/entities';
import { useAsync } from '@/lib/useAsync';
import EntityPage from './EntityPage';

type DeliveryDetailTab = 'targets' | 'channels' | 'logs';

interface TabDef {
  key: DeliveryDetailTab;
  label: string;
  perm: string;
  entityKey: string;
  countPath: string;
  hint: string;
}

const TAB_DEFS: readonly TabDef[] = [
  {
    key: 'targets',
    label: '投递目标',
    perm: 'GET:/msg/delivery-target/page',
    entityKey: 'delivery-target',
    countPath: '/msg/delivery-target/count',
    hint: '一次投递展开到接收目标的结果与重试次数。',
  },
  {
    key: 'channels',
    label: '投递渠道任务',
    perm: 'GET:/msg/delivery-channel/page',
    entityKey: 'delivery-channel',
    countPath: '/msg/delivery-channel/count',
    hint: '每个目标在具体渠道上的发送任务与失败原因。',
  },
  {
    key: 'logs',
    label: '渠道投递日志',
    perm: 'GET:/msg/delivery-channel-log/page',
    entityKey: 'delivery-channel-log',
    countPath: '/msg/delivery-channel-log/count',
    hint: '渠道适配器每次调用的请求摘要与响应。',
  },
];

function isDeliveryDetailTab(value: string | null): value is DeliveryDetailTab {
  return value === 'targets' || value === 'channels' || value === 'logs';
}

export default function DeliveryDetailPage() {
  const { hasPerm, authzFresh, authzError, refreshAuthz, session } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');

  if (session && !authzFresh) {
    if (authzError) {
      return (
        <EmptyState
          title="账号权限加载失败"
          description={`无法重新校验当前页面权限：${authzError}。为避免使用过期授权，页面暂未加载。`}
          action={
            <Button size="sm" onClick={() => void refreshAuthz()}>
              重新加载
            </Button>
          }
        />
      );
    }
    return <LoadingBlock label="正在校验当前账号权限…" />;
  }

  const allowed = TAB_DEFS.filter((tab) => hasPerm(tab.perm));

  if (allowed.length === 0) {
    return (
      <EmptyState
        title="没有投递明细的查看权限"
        description="查看投递目标、投递渠道任务或渠道投递日志，需要至少具备其中一张表的查询权限。请让管理员在「角色 → 授权」里分配对应权限。"
      />
    );
  }

  const activeKey: DeliveryDetailTab =
    isDeliveryDetailTab(urlTab) && allowed.some((tab) => tab.key === urlTab)
      ? urlTab
      : allowed[0].key;
  const activeDef = allowed.find((tab) => tab.key === activeKey)!;

  const allowedSig = allowed.map((tab) => tab.key).join(',');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[12.5px] text-muted">
          投递结果分三层：<span className="text-ink-soft">投递目标</span> →{' '}
          <span className="text-ink-soft">投递渠道任务</span> →{' '}
          <span className="text-ink-soft">渠道投递日志</span>，按投递 ID 或目标 ID 逐层下钻。
        </p>
        <span className="text-[12px] text-muted">{activeDef.hint}</span>
      </div>
      <Tabs<DeliveryDetailTab>
        ariaLabel="投递明细"
        className="min-h-0 flex-1"
        panelClassName="min-h-0 flex-1"
        value={activeKey}
        onChange={(next) => {
          const params = new URLSearchParams(searchParams);
          if (next === 'targets') params.delete('tab');
          else params.set('tab', next);
          setSearchParams(params, { replace: true });
        }}
        items={allowed.map(
          (tab): TabItem<DeliveryDetailTab> => ({
            key: tab.key,
            label: <TabLabel tab={tab} allowedSig={allowedSig} />,
            children: <EntityPage key={tab.entityKey} config={entityOf(tab.entityKey)!} />,
          }),
        )}
      />
    </div>
  );
}

/** 页签文字 + 行数（/count 失败就不显示数字） */
function TabLabel({ tab, allowedSig }: { tab: TabDef; allowedSig: string }) {
  const counts = useAsync<Partial<Record<DeliveryDetailTab, number>>>(
    async () => {
      const pairs = await Promise.all(
        TAB_DEFS.filter((def) => allowedSig.split(',').includes(def.key)).map(async (def) => {
          try {
            const text = await apiGet<string>(def.countPath);
            const value = Number(text);
            return [def.key, Number.isFinite(value) ? value : undefined] as const;
          } catch {
            return [def.key, undefined] as const;
          }
        }),
      );
      const result: Partial<Record<DeliveryDetailTab, number>> = {};
      for (const [key, value] of pairs) {
        if (value !== undefined) result[key] = value;
      }
      return result;
    },
    [allowedSig],
    {},
    'msg-delivery-detail-counts',
  );
  const count = counts.data[tab.key];
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span>{tab.label}</span>
      {count !== undefined ? (
        <span className="tnum text-[11px] font-normal text-muted">{count}</span>
      ) : null}
    </span>
  );
}
