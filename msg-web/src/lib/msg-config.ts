/**
 * # 消息配置快照（前端聚合）
 *
 * 消息定义列表的「接收目标 / 投递渠道」摘要，以及工作台的「配置体检 / 配置资产」，
 * 都来自同一组配置表。表量级在百条以内，这里一次性拉全并在前端建索引，不新增后端接口。
 *
 * 口径（与 msg-svr 的投递解析保持一致）：
 * - 一个目标显式绑定了渠道（`msg_message_target_channel`）就用显式渠道；
 * - 没显式绑定才回退目标类别的默认渠道（`msg_target_category_channel` 里 isDefault 的绑定）；
 * - 渠道已停用（`enabled=false`）不算可用渠道。
 *
 * P1 把「默认渠道集」并进目标类别并废弃 `is_default` 后，这里只需把 `defaultsOfCategory`
 * 的 `Boolean(row.isDefault)` 去掉即可（该类别全部绑定都是默认渠道）。
 */
import { crudOf } from '@/api/crud';
import type { Row } from '@/api/types';
import { useAsync } from '@/lib/useAsync';

export interface MsgConfigBundle {
  messages: Row[];
  targets: Row[];
  bindings: Row[];
  categories: Row[];
  categoryChannels: Row[];
  channels: Row[];
  eventSources: Row[];
  messageCategories: Row[];
  /** 任一表读取失败（部分数据可能缺失，摘要按已有数据计算） */
  failed: boolean;
}

export const EMPTY_CONFIG_BUNDLE: MsgConfigBundle = {
  messages: [],
  targets: [],
  bindings: [],
  categories: [],
  categoryChannels: [],
  channels: [],
  eventSources: [],
  messageCategories: [],
  failed: false,
};

/** 一次性读取配置类表；任何一张失败不抛错，用 failed 标记给界面降级 */
export async function loadMsgConfigBundle(): Promise<MsgConfigBundle> {
  const results = await Promise.allSettled([
    crudOf('/msg/message').list(),
    crudOf('/msg/message-target').list(),
    crudOf('/msg/message-target-channel').list(),
    crudOf('/msg/target-category').list(),
    crudOf('/msg/target-category-channel').list(),
    crudOf('/msg/channel').list(),
    crudOf('/msg/event-source').list(),
    crudOf('/msg/message-category').list(),
  ]);
  const pick = (index: number): Row[] => {
    const result = results[index];
    return result.status === 'fulfilled' ? (result.value as Row[]) : [];
  };
  return {
    messages: pick(0),
    targets: pick(1),
    bindings: pick(2),
    categories: pick(3),
    categoryChannels: pick(4),
    channels: pick(5),
    eventSources: pick(6),
    messageCategories: pick(7),
    failed: results.some((result) => result.status === 'rejected'),
  };
}

/** 共享缓存键：消息列表、消息详情、工作台读同一份配置快照 */
export const MSG_CONFIG_BUNDLE_KEY = 'msg-config-bundle';

export function useMsgConfigBundle() {
  return useAsync<MsgConfigBundle>(loadMsgConfigBundle, [], EMPTY_CONFIG_BUNDLE, MSG_CONFIG_BUNDLE_KEY);
}

export interface ChannelRef {
  id: string;
  name: string;
  channelType: string;
  enabled: boolean;
}

export interface MessageTargetSummary {
  /** 这条消息的接收目标规则数 */
  count: number;
  /** 涉及的目标类别名称（去重，按类别列表顺序） */
  categoryNames: string[];
  /** 解析后的可用渠道（去重） */
  channels: ChannelRef[];
  hasAvailableChannel: boolean;
}

export interface TargetHealthItem {
  target: Row;
  categoryName: string;
  reason: string;
}

export interface CategoryHealthItem {
  category: Row;
}

export interface ConfigHealth {
  /** 启用但没有任何接收目标的消息 */
  noTargetMessages: Row[];
  /** 目标解析不出任何可用渠道（无显式渠道且类别无默认渠道，或渠道全停用） */
  targetsNoChannel: TargetHealthItem[];
  /** 目标解析出的渠道里存在已停用的渠道 */
  targetsDisabledChannel: TargetHealthItem[];
  /** 没有任何默认渠道绑定的目标类别 */
  categoriesNoDefault: CategoryHealthItem[];
  /** 体检卡片的数值：启用但无接收目标的消息条数（与消息定义列表「未配置目标」一致） */
  issueCount: number;
}

export interface MsgConfigInsights {
  /** 消息 id → 目标 / 渠道摘要 */
  summaries: Map<string, MessageTargetSummary>;
  /** 目标类别 id → 默认渠道 id 列表 */
  categoryDefaults: Map<string, string[]>;
  /** 目标 id → 显式渠道 id 列表 */
  targetChannels: Map<string, string[]>;
  channelsById: Map<string, ChannelRef>;
  categoriesById: Map<string, Row>;
  health: ConfigHealth;
  /** 每条消息对应的目标行 */
  targetsByMessage: Map<string, Row[]>;
}

function textOf(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

export function channelRefOf(row: Row): ChannelRef {
  return {
    id: textOf(row.id),
    name: textOf(row.name) || textOf(row.channelType) || `渠道 #${textOf(row.id)}`,
    channelType: textOf(row.channelType),
    enabled: row.enabled !== false,
  };
}

export function buildConfigInsights(bundle: MsgConfigBundle): MsgConfigInsights {
  const channelsById = new Map<string, ChannelRef>();
  for (const row of bundle.channels) {
    channelsById.set(textOf(row.id), channelRefOf(row));
  }
  const categoriesById = new Map<string, Row>();
  for (const row of bundle.categories) {
    categoriesById.set(textOf(row.id), row);
  }

  const targetChannels = new Map<string, string[]>();
  for (const row of bundle.bindings) {
    const targetId = textOf(row.messageTargetId);
    const list = targetChannels.get(targetId) ?? [];
    list.push(textOf(row.channelId));
    targetChannels.set(targetId, list);
  }

  const categoryDefaults = new Map<string, string[]>();
  for (const row of bundle.categoryChannels) {
    // P1 废弃 is_default 后去掉这里的过滤，直接收该类别全部绑定。
    if (!row.isDefault) continue;
    const categoryId = textOf(row.targetCategoryId);
    const list = categoryDefaults.get(categoryId) ?? [];
    list.push(textOf(row.channelId));
    categoryDefaults.set(categoryId, list);
  }

  const targetsByMessage = new Map<string, Row[]>();
  for (const row of bundle.targets) {
    const messageId = textOf(row.messageId);
    const list = targetsByMessage.get(messageId) ?? [];
    list.push(row);
    targetsByMessage.set(messageId, list);
  }

  const resolveTargetChannels = (target: Row): string[] => {
    const explicit = targetChannels.get(textOf(target.id)) ?? [];
    if (explicit.length > 0) return explicit;
    return categoryDefaults.get(textOf(target.targetCategoryId)) ?? [];
  };

  const categoryOrder = bundle.categories.map((row) => textOf(row.id));
  const summaries = new Map<string, MessageTargetSummary>();
  for (const message of bundle.messages) {
    const messageId = textOf(message.id);
    const targets = targetsByMessage.get(messageId) ?? [];
    const categoryNames: string[] = [];
    const channelList: ChannelRef[] = [];
    const seenChannels = new Set<string>();
    for (const target of targets) {
      const categoryId = textOf(target.targetCategoryId);
      const categoryName = textOf(categoriesById.get(categoryId)?.name) || `未知类别 #${categoryId.slice(0, 6)}`;
      if (!categoryNames.includes(categoryName)) categoryNames.push(categoryName);
      for (const channelId of resolveTargetChannels(target)) {
        const channel = channelsById.get(channelId);
        if (!channel || !channel.enabled || seenChannels.has(channel.id)) continue;
        seenChannels.add(channel.id);
        channelList.push(channel);
      }
    }
    categoryNames.sort((a, b) => {
      const ai = categoryOrder.findIndex((id) => textOf(categoriesById.get(id)?.name) === a);
      const bi = categoryOrder.findIndex((id) => textOf(categoriesById.get(id)?.name) === b);
      return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
    });
    summaries.set(messageId, {
      count: targets.length,
      categoryNames,
      channels: channelList,
      hasAvailableChannel: channelList.length > 0,
    });
  }

  // ---- 配置体检 ----
  const noTargetMessages = bundle.messages.filter(
    (message) => message.enabled !== false && (targetsByMessage.get(textOf(message.id)) ?? []).length === 0,
  );

  const targetsNoChannel: TargetHealthItem[] = [];
  const targetsDisabledChannel: TargetHealthItem[] = [];
  for (const target of bundle.targets) {
    const categoryId = textOf(target.targetCategoryId);
    const categoryName = textOf(categoriesById.get(categoryId)?.name) || `未知类别 #${categoryId.slice(0, 6)}`;
    const resolvedIds = resolveTargetChannels(target);
    const resolved = resolvedIds.map((id) => channelsById.get(id)).filter((item): item is ChannelRef => Boolean(item));
    const enabled = resolved.filter((item) => item.enabled);
    if (enabled.length === 0) {
      const hasExplicit = (targetChannels.get(textOf(target.id)) ?? []).length > 0;
      targetsNoChannel.push({
        target,
        categoryName,
        reason: hasExplicit
          ? '显式指定的渠道都已停用或不存在'
          : resolved.length === 0
            ? '未指定渠道，目标类别也没有默认渠道'
            : '解析出的渠道全部已停用',
      });
    }
    if (resolved.some((item) => !item.enabled)) {
      targetsDisabledChannel.push({
        target,
        categoryName,
        reason: resolved
          .filter((item) => !item.enabled)
          .map((item) => `${item.name} 已停用`)
          .join('、'),
      });
    }
  }

  const categoriesNoDefault: CategoryHealthItem[] = bundle.categories
    .filter((category) => (categoryDefaults.get(textOf(category.id)) ?? []).length === 0)
    .map((category) => ({ category }));

  return {
    summaries,
    categoryDefaults,
    targetChannels,
    channelsById,
    categoriesById,
    targetsByMessage,
    health: {
      noTargetMessages,
      targetsNoChannel,
      targetsDisabledChannel,
      categoriesNoDefault,
      issueCount: noTargetMessages.length,
    },
  };
}
