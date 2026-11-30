/**
 * # 事件来源页签
 *
 * 消息侧的多数列表都要先选来源再看内容：来源是一张字典表（不是固定枚举），
 * 所以页签由调用方传入的行动态生成。空字符串代表「全部」，与查询参数里
 * 「不传来源条件」对应；不要改用字典 ID 0，服务端不会把它当空条件。
 */

import { Tabs } from 'antd';
import type { Row } from '../api/types';

export const ALL_SOURCES = '';

/** # 来源页签属性 */
export interface SourceTabsProps {
  /** 事件来源行，至少要有 `id` / `name` / `code` */
  sources: Row[];
  /** 当前选中的来源 ID；空串表示全部 */
  value: string;
  /** 切换来源：立即按新来源重查，由调用方负责同步筛选条件 */
  onChange: (sourceId: string) => void;
}

/** # 按事件来源切分列表视角 */
export default function SourceTabs({ sources, value, onChange }: SourceTabsProps) {
  return (
    <Tabs
      size="small"
      activeKey={value}
      onChange={onChange}
      items={[
        { key: ALL_SOURCES, label: '全部来源' },
        ...sources.map((source) => ({
          key: String(source.id),
          label: String(source.name || source.code || source.id),
        })),
      ]}
    />
  );
}
