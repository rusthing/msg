/**
 * # 队列（合并页）
 *
 * 把原来两个平级菜单「消息队列 / 投递队列」合成一个页面两张页签：
 * 先看消息队列（待投递的消息积压），再看投递队列（渠道待发送的投递任务）。
 *
 * - 页签在 URL：`?tab=message|delivery`（默认 message）；
 * - 两个页签分别按 `GET:/msg/message-queue/page`、`GET:/msg/delivery-queue/page` 鉴权。
 */
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { Tabs, type TabItem } from '@/components/ui/tabs';
import { Button, EmptyState, LoadingBlock } from '@/components/ui/primitives';
import { entityOf } from '@/entities';
import EntityPage from './EntityPage';

type QueueTab = 'message' | 'delivery';

const TAB_DEFS: readonly { key: QueueTab; label: string; perm: string; entityKey: string }[] = [
  {
    key: 'message',
    label: '消息队列',
    perm: 'GET:/msg/message-queue/page',
    entityKey: 'message-queue',
  },
  {
    key: 'delivery',
    label: '投递队列',
    perm: 'GET:/msg/delivery-queue/page',
    entityKey: 'delivery-queue',
  },
];

export default function QueuePage() {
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
        title="没有队列的查看权限"
        description="查看消息队列或投递队列，需要具备对应队列的查询权限。请让管理员在「角色 → 授权」里分配对应权限。"
      />
    );
  }

  const activeKey: QueueTab =
    (urlTab === 'message' || urlTab === 'delivery') && allowed.some((tab) => tab.key === urlTab)
      ? urlTab
      : allowed[0].key;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 text-[12.5px] text-muted">
        消息队列：等待投递的消息积压；投递队列：渠道待发送的投递任务。积压不降时先看队列表的条数与最老一条的进入时间。
      </div>
      <Tabs<QueueTab>
        ariaLabel="队列"
        className="min-h-0 flex-1"
        panelClassName="min-h-0 flex-1"
        value={activeKey}
        onChange={(next) => {
          const params = new URLSearchParams(searchParams);
          if (next === 'message') params.delete('tab');
          else params.set('tab', next);
          setSearchParams(params, { replace: true });
        }}
        items={allowed.map(
          (tab): TabItem<QueueTab> => ({
            key: tab.key,
            label: tab.label,
            children: <EntityPage key={tab.entityKey} config={entityOf(tab.entityKey)!} />,
          }),
        )}
      />
    </div>
  );
}
