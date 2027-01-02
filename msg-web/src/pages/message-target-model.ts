/**
 * # 消息目标 · 领域口径（纯函数）
 *
 * 消息目标的三件事在数据上挤在一行里：发给谁（target_category + target_id）、
 * 什么时候发（match_labels）、走哪些渠道（绑定表）。后端对「发给谁」有三种
 * 完全不同的语义，旧页面只靠 target_id 是否为空 + 类别上的技术字段猜，导致：
 *
 * - 类别配了 `targetKeys`（用户/角色/组织都配了）时，空目标不是「全部」而是
 *   「从消息标签动态取」；旧列表却一律显示成「全部目标」，编辑时还会被强制清空；
 * - `allowBroadcast` 与 `targetKeys` 同时为真时，空目标按 `targetKeys` 动态解析，
 *   不是广播（见 msg-svr `target_ids_of`），UI 不能再给出「全部」选项；
 * - 具体目标与动态目标可以共存，不能因为类别有 `targetKeys` 就禁止选具体对象。
 *
 * 这里把三种语义显式化成 `TargetMode`，页面与表单只认这一个口径。
 */

import type { DirectoryKind } from '../api/directory';
import type { Row } from '../api/types';
import { keywordMatcher } from '../lib/keyword';

/** 目标标识的三种取值方式 */
export type TargetMode = 'pick' | 'all' | 'label';

export interface TargetModeOption {
  value: TargetMode;
  label: string;
}

export interface ConditionRow {
  key?: string;
  value?: string;
}

export interface ConditionKeyDef {
  key: string;
  label: string;
  /** 值输入框的提示示例 */
  placeholder?: string;
}

/**
 * 常用条件字段；键仍允许自定义（AutoComplete 可以手输）。
 *
 * 前三个是消息中心内置条件字段（优先级高于发布方 labels，同名标签会被剔除）：
 * - `eventCode`：消息的事件编码（按事件分流，不再用发布方自造的 policyCode 标签）；
 * - `noticeType`：通知场景（普通通知没有该键；超时催办为 timeoutUnconfirmed / timeoutUnhandled）；
 * - `noticeSeq`：催办级次（第几级，对应催办规则 seq）。
 */
export const CONDITION_KEY_DEFS: ConditionKeyDef[] = [
  { key: 'eventCode', label: '事件编码', placeholder: '消息事件编码，如 alarm.dtw.sos' },
  { key: 'noticeType', label: '通知场景', placeholder: '如 timeoutUnconfirmed' },
  { key: 'noticeSeq', label: '催办级次', placeholder: '第几级催办，如 1' },
  { key: 'alertLevelId', label: '报警级别', placeholder: '报警级别 ID，如 32' },
  { key: 'regionId', label: '区域', placeholder: '区域 ID，如 9' },
  { key: 'locatorCode', label: '定位卡', placeholder: '定位卡编号，如 C001' },
  { key: 'cardCode', label: '卡号', placeholder: '卡号' },
];

const CONDITION_KEY_LABELS = new Map(CONDITION_KEY_DEFS.map((item) => [item.key, item.label]));

/** 通知场景（内置 noticeType 字段）的展示名与候选值 */
export const NOTICE_TYPE_LABELS: Record<string, string> = {
  timeoutUnconfirmed: '超时未确认催办',
  timeoutUnhandled: '超时未处理催办',
};

/** 催办级次的候选上限（与后端催办规则 seq 上限 99 相比只给常用 1~10 做建议，仍可手输） */
const NOTICE_SEQ_SUGGESTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export const CHANNEL_TYPE_LABELS: Record<string, string> = {
  sms: '短信',
  email: '邮件',
  websocket: 'WebSocket',
  nats: 'NATS',
  sse: 'SSE',
};

export function channelTypeLabel(type: unknown): string {
  const code = String(type ?? '').trim();
  return CHANNEL_TYPE_LABELS[code] ?? code;
}

export function channelLabel(channel: Row | undefined, fallbackId = ''): string {
  if (!channel) return `渠道 #${fallbackId}`;
  return String(channel.name || channelTypeLabel(channel.channelType) || fallbackId || channel.id);
}

/** 目标类别的展示名 */
export function categoryLabel(category: Row | undefined): string {
  if (!category) return '未知类别';
  return String(category.name || category.code || category.id || '');
}

const SUBJECT_SOURCES: Record<string, DirectoryKind> = {
  user: 'user',
  role: 'role',
  org: 'org',
};

/** 目标类别映射到平台目录种类；非人员类别返回 undefined */
export function subjectSourceOf(category: Row | undefined): DirectoryKind | undefined {
  if (!category) return undefined;
  return SUBJECT_SOURCES[String(category.code ?? '')];
}

/** `targetKeys` 逗号分隔，清洗成键列表 */
export function splitTargetKeys(raw: unknown): string[] {
  return String(raw ?? '')
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 一条已有目标当前处于哪种方式。
 *
 * 后端解析顺序：非空 `targetId` 最具体；空且类别配了 `targetKeys` 走标签动态；
 * 空且没配 `targetKeys` 才是类别广播。
 */
export function targetModeOf(targetId: unknown, category: Row | undefined): TargetMode {
  if (String(targetId ?? '').trim()) return 'pick';
  return splitTargetKeys(category?.targetKeys).length ? 'label' : 'all';
}

/** 新建时的默认方式：人员目录优先「指定对象」，其余按后端语义兜底 */
export function defaultTargetMode(category: Row | undefined, hasDirectory: boolean): TargetMode {
  if (hasDirectory) return 'pick';
  if (splitTargetKeys(category?.targetKeys).length) return 'label';
  if (Boolean(category?.allowBroadcast)) return 'all';
  return 'pick';
}

/**
 * 当前类别可选的接收方式。
 *
 * 配了 `targetKeys` 时，空目标的语义已被「标签动态」占用（即使 allowBroadcast 为真），
 * 所以「全部」只在没有配置 `targetKeys` 且允许广播时出现。
 */
export function modesForCategory(category: Row | undefined, hasDirectory: boolean): TargetModeOption[] {
  if (!category) return [];
  const options: TargetModeOption[] = [
    { value: 'pick', label: hasDirectory ? '指定对象' : '指定标识' },
  ];
  if (splitTargetKeys(category.targetKeys).length) {
    options.push({ value: 'label', label: '由事件标签指定' });
  } else if (Boolean(category.allowBroadcast)) {
    options.push({ value: 'all', label: `全部${categoryLabel(category)}` });
  }
  return options;
}

/** `match_labels` 原串 → 键值对；非法时 rows 为空并回报 invalid */
export function parseConditions(raw: unknown): { rows: ConditionRow[]; invalid: boolean } {
  const text = String(raw ?? '').trim();
  if (!text || text === '{}') return { rows: [], invalid: false };
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { rows: [], invalid: true };
    }
    return {
      rows: Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
        key,
        value: value === null || value === undefined ? '' : String(value),
      })),
      invalid: false,
    };
  } catch {
    return { rows: [], invalid: true };
  }
}

export type BuildConditionsResult =
  | { ok: true; matchLabels: string }
  | { ok: false; error: string };

/**
 * 条件行 → `match_labels` JSON。
 *
 * 空行忽略；只填了键或只填了值都报错；键重复报错（JSON 重复键后者覆盖前者，
 * 静默丢一条就是「目标永远不命中」）。没有条件时写空串而不是 `{}`。
 */
export function buildMatchLabels(rows: ConditionRow[] | undefined): BuildConditionsResult {
  const map: Record<string, string> = {};
  for (const row of rows ?? []) {
    const key = String(row?.key ?? '').trim();
    const value = String(row?.value ?? '').trim();
    if (!key && !value) continue;
    if (!key) return { ok: false, error: '生效条件只填了值，请补上条件字段' };
    if (!value) return { ok: false, error: `生效条件「${CONDITION_KEY_LABELS.get(key) ?? key}」缺少取值` };
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      return { ok: false, error: `生效条件重复：${CONDITION_KEY_LABELS.get(key) ?? key}（${key}）` };
    }
    map[key] = value;
  }
  return { ok: true, matchLabels: Object.keys(map).length ? JSON.stringify(map) : '' };
}

export interface ConditionDescription {
  /** 字段的中文名；未知键直接回显键 */
  label: string;
  /** 展示值：已知映射（eventCode / noticeType / noticeSeq）翻成可读文本，其余原样 */
  value: string;
  /** 原始 `key=value`，给 tooltip 用 */
  raw: string;
}

export function conditionKeyLabel(key: string): string {
  return CONDITION_KEY_LABELS.get(key) ?? key;
}

export function describeCondition(row: ConditionRow, messages: Row[]): ConditionDescription {
  const key = String(row.key ?? '').trim();
  const rawValue = String(row.value ?? '').trim();
  let value = rawValue;
  if (key === 'eventCode') {
    const hit = messages.find((message) => String(message.eventCode ?? '') === rawValue);
    if (hit) value = String(hit.name || hit.eventCode || rawValue);
  } else if (key === 'noticeType') {
    value = NOTICE_TYPE_LABELS[rawValue] ?? rawValue;
  } else if (key === 'noticeSeq') {
    value = rawValue ? `第 ${rawValue} 级` : rawValue;
  }
  return { label: conditionKeyLabel(key), value, raw: `${key}=${rawValue}` };
}

/** 条件值候选：能枚举的给下拉建议，写错一个字符目标就永远不命中 */
export function conditionValueOptions(key: string, messages: Row[]): { value: string; label: string }[] {
  if (key === 'eventCode') {
    const seen = new Set<string>();
    const options: { value: string; label: string }[] = [];
    for (const message of messages) {
      const code = String(message.eventCode ?? '').trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      const name = String(message.name ?? '').trim();
      options.push({ value: code, label: name ? `${name}（${code}）` : code });
    }
    return options.sort((left, right) => left.value.localeCompare(right.value));
  }
  if (key === 'noticeType') {
    return Object.entries(NOTICE_TYPE_LABELS).map(([value, label]) => ({ value, label }));
  }
  if (key === 'noticeSeq') {
    return NOTICE_SEQ_SUGGESTIONS.map((seq) => ({ value: String(seq), label: `第 ${seq} 级` }));
  }
  return [];
}

export function conditionValuePlaceholder(key: string | undefined): string {
  const def = CONDITION_KEY_DEFS.find((item) => item.key === String(key ?? '').trim());
  return def?.placeholder ?? '条件取值';
}

/** 左部消息多选：切换单条消息的选中态（不改入参）。 */
export function toggleMessageSelection(current: readonly string[], id: string): string[] {
  return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
}

/**
 * 按选中消息拼 `search/page` 的 Bean Searcher 入参：`message_id-op=il` +
 * `message_id-0…N`。空选择不返回任何条件（调用方不应在这种情况下发查询，
 * 否则会退化成「全部消息的目标」）。
 */
export function messageScopeParams(messageIds: readonly string[]): Record<string, string> {
  const params: Record<string, string> = {};
  if (messageIds.length === 0) return params;
  params['message_id-op'] = 'il';
  messageIds.forEach((id, index) => {
    params[`message_id-${index}`] = String(id);
  });
  return params;
}

/** 一条目标的唯一键：消息 + 目标类别 + 目标标识 + 生效条件（与表上唯一索引同口径）。 */
export function targetRuleKey(
  messageId: unknown,
  targetCategoryId: unknown,
  targetId: unknown,
  matchLabels: unknown,
): string {
  return [String(messageId), String(targetCategoryId), String(targetId ?? ''), String(matchLabels ?? '')].join(
    '\u001f',
  );
}

/** 多行已选目标的渠道集合完全一致时返回这组渠道，否则返回空（批量改渠道不预填）。 */
export function commonChannelIds(channelIdsByTarget: readonly (readonly string[])[]): string[] {
  if (channelIdsByTarget.length === 0) return [];
  const signatures = channelIdsByTarget.map((ids) =>
    [...new Set(ids.map(String))].sort().join(','),
  );
  if (!signatures.every((signature) => signature === signatures[0])) return [];
  return [...new Set(channelIdsByTarget[0].map(String))];
}

/** 消息分类字典的展示顺序：普通消息、报警、遥测、遥控；其余新建分类按名称排在后面。 */
const MESSAGE_CATEGORY_ORDER = ['normal', 'alarm', 'telemetry', 'locator_card'];

/** 消息分类下拉顺序：固定四类按约定顺序排前，未知分类按名称排后。 */
export function sortMessageCategories(categories: readonly Row[]): Row[] {
  const rank = new Map(MESSAGE_CATEGORY_ORDER.map((code, index) => [code, index]));
  return [...categories].sort((left, right) => {
    const leftRank = rank.get(String(left.code ?? '')) ?? MESSAGE_CATEGORY_ORDER.length;
    const rightRank = rank.get(String(right.code ?? '')) ?? MESSAGE_CATEGORY_ORDER.length;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return String(left.name || left.code || left.id || '').localeCompare(
      String(right.name || right.code || right.id || ''),
    );
  });
}

/** 消息分类展示名。 */
export function messageCategoryLabel(category: Row | undefined): string {
  if (!category) return '未分类';
  return String(category.name || category.code || category.id || '未分类');
}

export type MessageCategoryTone = 'neutral' | 'danger' | 'info' | 'violet';

/** 消息分类的标识色：报警红、遥测蓝、遥控紫、普通消息灰。 */
export function messageCategoryTone(code: unknown): MessageCategoryTone {
  switch (String(code ?? '').trim()) {
    case 'alarm':
      return 'danger';
    case 'telemetry':
      return 'info';
    case 'locator_card':
      return 'violet';
    default:
      return 'neutral';
  }
}

/** 事件分组筛选的「未分组」哨兵值（真实分组 ID 都是数字串，不会冲突）。 */
export const UNGROUPED_EVENT_GROUP = '__ungrouped__';

/** 事件分组展示名：名称优先，其次编码，再次主键。 */
export function eventGroupLabel(group: Row | undefined): string {
  if (!group) return '';
  return String(group.name || group.code || group.id || '');
}

export interface EventGroupFilterOption {
  value?: string;
  label: string;
  options?: EventGroupFilterOption[];
}

/**
 * 左栏「事件分组」下拉选项：随事件来源联动。
 * - 选了具体来源：只列该来源下的分组；
 * - 全部来源：按来源分组（optgroup）列出来源下的分组；
 * - 末尾固定「未分组」；已归档分组标注「已归档」仍可选（历史消息还能筛出来）。
 */
export function eventGroupFilterOptions(
  groups: readonly Row[],
  sources: readonly Row[],
  sourceId: string,
): EventGroupFilterOption[] {
  const labelOf = (group: Row) =>
    group.archived === true ? `${eventGroupLabel(group)}（已归档）` : eventGroupLabel(group);
  const byName = (left: Row, right: Row) => eventGroupLabel(left).localeCompare(eventGroupLabel(right));
  const ungrouped: EventGroupFilterOption = { value: UNGROUPED_EVENT_GROUP, label: '未分组' };
  if (sourceId) {
    const rows = groups
      .filter((group) => String(group.eventSourceId ?? '') === sourceId)
      .sort(byName)
      .map((group) => ({ value: String(group.id), label: labelOf(group) }));
    return [...rows, ungrouped];
  }
  const sourceOrder = new Map(sources.map((source, index) => [String(source.id), index]));
  const sourceName = new Map(
    sources.map((source) => [String(source.id), String(source.name || source.code || source.id)]),
  );
  const buckets = new Map<string, Row[]>();
  for (const group of groups) {
    const key = String(group.eventSourceId ?? '');
    const list = buckets.get(key) ?? [];
    list.push(group);
    buckets.set(key, list);
  }
  const options: EventGroupFilterOption[] = [];
  for (const [key, rows] of [...buckets.entries()].sort((left, right) => {
    const leftRank = sourceOrder.get(left[0]) ?? Number.MAX_SAFE_INTEGER;
    const rightRank = sourceOrder.get(right[0]) ?? Number.MAX_SAFE_INTEGER;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return left[0].localeCompare(right[0]);
  })) {
    options.push({
      label: sourceName.get(key) ?? '未知来源',
      options: rows.sort(byName).map((group) => ({ value: String(group.id), label: labelOf(group) })),
    });
  }
  return [...options, ungrouped];
}

/** 来源切换后校正事件分组选择：选了具体分组且不属于新来源时清空（未分组对所有来源都有效）。 */
export function reconcileEventGroupFilter(
  current: string,
  groups: readonly Row[],
  nextSourceId: string,
): string {
  if (!current || current === UNGROUPED_EVENT_GROUP || !nextSourceId) return current;
  const group = groups.find((row) => String(row.id) === current);
  if (!group) return '';
  return String(group.eventSourceId ?? '') === nextSourceId ? current : '';
}

/**
 * 左部消息列表过滤：来源 + 消息分类 + 事件分组 + 关键字（名称/事件编码），按事件编码排序。
 * 关键字与来源沿用原来的本地过滤口径；分类为空表示全部分类；事件分组为空表示全部分组，
 * `UNGROUPED_EVENT_GROUP` 只看没有分组的消息。
 */
export function filterMessageList(
  messages: readonly Row[],
  filter: { sourceId?: string; categoryId?: string; eventGroupId?: string; keyword?: string },
): Row[] {
  const matches = keywordMatcher(filter.keyword ?? '');
  const sourceId = String(filter.sourceId ?? '');
  const categoryId = String(filter.categoryId ?? '');
  const eventGroupId = String(filter.eventGroupId ?? '');
  return messages
    .filter((row) => !sourceId || String(row.eventSourceId) === sourceId)
    .filter((row) => !categoryId || String(row.categoryId) === categoryId)
    .filter((row) => {
      if (!eventGroupId) return true;
      const value = String(row.eventGroupId ?? '').trim();
      return eventGroupId === UNGROUPED_EVENT_GROUP ? !value : value === eventGroupId;
    })
    .sort((left, right) => String(left.eventCode ?? '').localeCompare(String(right.eventCode ?? '')))
    .filter((row) => matches(`${String(row.name ?? '')}\n${String(row.eventCode ?? '')}`));
}
