/**
 * # 投递记录列表（挂在「投递记录」菜单上的包装页）
 *
 * 在通用 EntityPage 之上补三件事：
 * 1. 行点击 → 投递链路抽屉（`DeliveryChainDrawer`，四层链路一次看完）；
 * 2. 「接收延迟」列紧挨「操作」列右固定，首屏不用横向滚动也能看到；
 * 3. 支持链接参数：`?messageId=` 带入消息条件（消息详情「查看全部投递」），
 *    `?open=<投递ID>` 直接打开该条投递的链路抽屉。
 */
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useToast } from '@/components/ui/overlay';
import type { ColumnsType } from '@/components/table-types';
import type { QueryParams } from '@/api/client';
import { crudOf } from '@/api/crud';
import type { MsgDeliveryVo, Row as MsgRow } from '@/api/types';
import { entityOf } from '@/entities';
import { durationMs, errorMessage } from '@/lib/format';
import EntityPage from './EntityPage';
import { DeliveryChainDrawer } from './DeliveryChainDrawer';

const DELIVERY_ENTITY = entityOf('delivery')!;

export default function DeliveryPage({ fixedFilters }: { fixedFilters?: QueryParams } = {}) {
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get('open');
  // 嵌入场景（消息详情「投递记录」tab）已由 fixedFilters 固定消息，不再读 URL 的 messageId
  const messageIdParam = fixedFilters ? '' : (searchParams.get('messageId') ?? '');
  const [chainRow, setChainRow] = useState<MsgDeliveryVo | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  useEffect(() => {
    if (!openId) {
      setChainRow(null);
      return;
    }
    let alive = true;
    crudOf<MsgDeliveryVo>('/msg/delivery')
      .byId(openId)
      .then((row) => {
        if (alive) setChainRow(row);
      })
      .catch((reason) => {
        if (alive) toast.error('投递记录读取失败', errorMessage(reason));
      });
    return () => {
      alive = false;
    };
    // toast 每次渲染引用可能变化，这里只关心 openId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  const closeChain = () => {
    setChainRow(null);
    if (openId) {
      const params = new URLSearchParams(searchParams);
      params.delete('open');
      setSearchParams(params, { replace: true });
    }
  };

  const extraColumns = useMemo<{ trailing: ColumnsType<MsgRow> }>(
    () => ({
      trailing: [
        {
          title: '接收延迟',
          key: 'receiveLatency',
          width: 110,
          align: 'right',
          render: (_: unknown, record: MsgRow) =>
            durationMs(record.businessTriggerMs as string, record.receiveMs as string),
        },
      ],
    }),
    [],
  );

  return (
    <>
      <EntityPage
        key={messageIdParam || 'delivery'}
        config={DELIVERY_ENTITY}
        fixedFilters={fixedFilters}
        initialDraft={messageIdParam ? { messageId: messageIdParam } : undefined}
        extraColumns={extraColumns}
        onRowClick={(record) => setChainRow(record as unknown as MsgDeliveryVo)}
        refreshSignal={refreshSignal}
      />
      <DeliveryChainDrawer
        delivery={chainRow}
        onClose={closeChain}
        onChanged={() => setRefreshSignal((value) => value + 1)}
      />
    </>
  );
}
