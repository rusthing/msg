/**
 * # 事件来源字典
 *
 * 来源按「先选来源再看数据」的口径放在各列表页顶部。字典量很小，一次性拉全
 * 即可；按名称排序，保证页签顺序在多次刷新之间稳定。
 */

import { useMemo } from 'react';
import { crudOf } from '../api/crud';
import type { Row } from '../api/types';
import { useAsync } from '@/lib/useAsync';

const sourceApi = crudOf('/msg/event-source');

/** # 事件来源选项 */
export function useEventSources() {
  const { data, loading, error, reload } = useAsync(() => sourceApi.list(), [], [] as Row[], 'msg-event-sources');
  const sources = useMemo(
    () =>
      [...data].sort((left, right) =>
        String(left.name || left.code || '').localeCompare(String(right.name || right.code || '')),
      ),
    [data],
  );
  return { sources, loading, error, reload };
}
