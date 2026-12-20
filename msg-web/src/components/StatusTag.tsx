/**
 * # 状态标签（msg 侧）
 *
 * 标签渲染、空值占位、未知值提示都由 kit 的 `ui/status-tag` 负责，这里只把 msg 的
 * 字典（`DicItem[]`：值 → 文案 → 颜色）接上去。msg 的状态列在总览与实体表里都是
 * 「一行里最想看的那一列」，所以用 `badge` 档（带状态点），扫读时比描边标签更跳。
 */
import { StatusTag as KitStatusTag, type StatusItem } from '@/components/ui/status-tag';
import type { DicItem } from '../dic';
import { EMPTY } from '../utils/format';

export default function StatusTag({ dic, value }: { dic: DicItem[]; value?: number | null }) {
  return (
    <KitStatusTag<number>
      items={dic as StatusItem<number>[]}
      value={value}
      variant="badge"
      emptyText={EMPTY}
    />
  );
}
