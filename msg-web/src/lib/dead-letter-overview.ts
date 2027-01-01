/**
 * # 未处理死信按主题聚合（工作台与死信页共用）
 *
 * 死信表只有分页查询，没有 group by 接口。这里先取总数，再按主键倒序一次拉回
 * 未处理记录（当前量级 220 条，单页上限 1000），在前端按原消息主题分组：
 * 每组给出条数、最近进入的一条（取它的转入原因与时间）。
 *
 * 超过 1000 条时退回「只按最近 1000 条聚合」，并在 truncated 上标记给界面提示；
 * 不新增后端接口。
 */
import { crudOf } from '@/api/crud';
import type { MsgDeadLetterVo } from '@/api/types';

export const DEAD_AGGREGATE_LIMIT = 1000;

export interface DeadGroup {
  subject: string;
  count: number;
  latest?: MsgDeadLetterVo;
}

export interface DeadOverview {
  total: number;
  simulated: number;
  groups: DeadGroup[];
  /** 超过单次拉取上限时只按最近 1000 条聚合 */
  truncated: boolean;
}

/** 死信主题的短名：常见主题给业务叫法，其余去掉 msg.delivery. 前缀 */
export function deadSubjectShortName(subject: string): string {
  if (subject === 'msg.delivery.locator') return '定位卡';
  if (subject === 'msg.delivery.email') return '邮件';
  if (subject === 'msg.delivery.websocket') return '大屏';
  if (subject === 'msg.delivery.sse') return 'Web 客户端';
  if (subject === 'msg.delivery.sms') return '短信';
  return subject.replace(/^msg\.delivery\./, '');
}

export async function loadDeadOverview(): Promise<DeadOverview> {
  const api = crudOf<MsgDeadLetterVo>('/msg/dead-letter');
  const head = await api.page({ handled: false, _page: 1, _size: 1 });
  const total = Number(head.total);
  if (total <= 0) {
    return { total: 0, simulated: 0, groups: [], truncated: false };
  }
  const size = Math.min(total, DEAD_AGGREGATE_LIMIT);
  const [pending, simulated] = await Promise.all([
    api.page({ handled: false, _page: 1, _size: size, _orderBy: 'id:desc' }),
    api.page({ handled: false, simulated: true, _page: 1, _size: 1 }).catch(() => null),
  ]);
  const map = new Map<string, DeadGroup>();
  for (const row of pending.list) {
    const subject = String(row.subject ?? '');
    const existing = map.get(subject);
    if (existing) {
      existing.count += 1;
    } else {
      // 已按主键倒序：同主题第一次出现的就是最近进入的一条
      map.set(subject, { subject, count: 1, latest: row });
    }
  }
  const groups = Array.from(map.values()).sort((a, b) => b.count - a.count);
  return {
    total,
    simulated: simulated ? Number(simulated.total) : 0,
    groups,
    truncated: total > size,
  };
}
