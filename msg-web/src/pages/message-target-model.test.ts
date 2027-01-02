import { describe, expect, it } from 'vitest';
import type { Row } from '../api/types';
import {
  buildMatchLabels,
  commonChannelIds,
  conditionValueOptions,
  defaultTargetMode,
  describeCondition,
  eventGroupFilterOptions,
  eventGroupLabel,
  filterMessageList,
  messageCategoryLabel,
  messageCategoryTone,
  messageScopeParams,
  modesForCategory,
  parseConditions,
  reconcileEventGroupFilter,
  sortMessageCategories,
  splitTargetKeys,
  targetModeOf,
  targetRuleKey,
  toggleMessageSelection,
  UNGROUPED_EVENT_GROUP,
} from './message-target-model';

const userCategory = { id: '1', code: 'user', name: '用户', allowBroadcast: true, targetKeys: 'userIds' } as Row;
const screenCategory = { id: '2', code: 'screen', name: '大屏', allowBroadcast: true, targetKeys: '' } as Row;
const cardCategory = { id: '3', code: 'locator-card-no', name: '定位卡', allowBroadcast: false, targetKeys: 'locatorCodes,locatorCode' } as Row;

describe('消息目标接收方式', () => {
  it('有具体 targetId 时是「指定对象」，不受类别 targetKeys 影响', () => {
    expect(targetModeOf('4250941554840326144', userCategory)).toBe('pick');
    expect(targetModeOf(' 4250941554840326144 ', userCategory)).toBe('pick');
  });

  it('空目标：配了 targetKeys 是动态，没配才是广播', () => {
    expect(targetModeOf('', userCategory)).toBe('label');
    expect(targetModeOf('', cardCategory)).toBe('label');
    expect(targetModeOf('', screenCategory)).toBe('all');
  });

  it('新建默认值：人员目录优先指定对象', () => {
    expect(defaultTargetMode(userCategory, true)).toBe('pick');
    expect(defaultTargetMode(cardCategory, false)).toBe('label');
    expect(defaultTargetMode(screenCategory, false)).toBe('all');
    expect(defaultTargetMode({ id: '9', allowBroadcast: false, targetKeys: '' } as Row, false)).toBe('pick');
  });

  it('targetKeys 与 allowBroadcast 同时为真时不再提供「全部」', () => {
    expect(modesForCategory(userCategory, true).map((item) => item.value)).toEqual(['pick', 'label']);
    expect(modesForCategory(screenCategory, false).map((item) => item.value)).toEqual(['pick', 'all']);
    expect(modesForCategory(cardCategory, false).map((item) => item.value)).toEqual(['pick', 'label']);
  });

  it('targetKeys 逗号/空白分隔都能拆', () => {
    expect(splitTargetKeys('locatorCodes, locatorCode')).toEqual(['locatorCodes', 'locatorCode']);
    expect(splitTargetKeys('  ')).toEqual([]);
  });
});

describe('生效条件 matchLabels', () => {
  it('空串与 {} 都是无条件', () => {
    expect(parseConditions('')).toEqual({ rows: [], invalid: false });
    expect(parseConditions('{}')).toEqual({ rows: [], invalid: false });
  });

  it('解析对象并把数字/布尔值转成字符串', () => {
    expect(parseConditions('{"eventCode":"alarm.dtw.sos","alertLevelId":84}')).toEqual({
      rows: [
        { key: 'eventCode', value: 'alarm.dtw.sos' },
        { key: 'alertLevelId', value: '84' },
      ],
      invalid: false,
    });
  });

  it('数组、非法 JSON 标记为 invalid', () => {
    expect(parseConditions('[]').invalid).toBe(true);
    expect(parseConditions('{oops').invalid).toBe(true);
  });

  it('拼回 JSON：空行忽略，空条件写空串', () => {
    expect(buildMatchLabels([])).toEqual({ ok: true, matchLabels: '' });
    expect(buildMatchLabels([{ key: ' ', value: ' ' }])).toEqual({ ok: true, matchLabels: '' });
    expect(buildMatchLabels([{ key: 'noticeType', value: 'timeoutUnconfirmed' }])).toEqual({
      ok: true,
      matchLabels: '{"noticeType":"timeoutUnconfirmed"}',
    });
  });

  it('缺值、缺键、重复键都报错', () => {
    expect(buildMatchLabels([{ key: 'noticeType', value: ' ' }]).ok).toBe(false);
    expect(buildMatchLabels([{ key: ' ', value: 'timeoutUnconfirmed' }]).ok).toBe(false);
    expect(
      buildMatchLabels([
        { key: 'noticeType', value: 'timeoutUnconfirmed' },
        { key: 'noticeType', value: 'timeoutUnhandled' },
      ]).ok,
    ).toBe(false);
  });

  it('展示时把 eventCode / noticeType / noticeSeq 翻成可读文本', () => {
    const messages = [{ id: '1', eventCode: 'alarm.dtw.sos', name: 'SOS 报警' }] as Row[];
    expect(describeCondition({ key: 'eventCode', value: 'alarm.dtw.sos' }, messages)).toEqual({
      label: '事件编码',
      value: 'SOS 报警',
      raw: 'eventCode=alarm.dtw.sos',
    });
    expect(describeCondition({ key: 'noticeType', value: 'timeoutUnconfirmed' }, messages).value).toBe(
      '超时未确认催办',
    );
    expect(describeCondition({ key: 'noticeSeq', value: '2' }, messages).value).toBe('第 2 级');
    expect(describeCondition({ key: 'customKey', value: 'v' }, messages)).toMatchObject({
      label: 'customKey',
      value: 'v',
    });
  });

  it('条件值候选：eventCode 用全部消息事件编码并带名称', () => {
    const options = conditionValueOptions('eventCode', [
      { id: '1', eventCode: 'alarm.b', name: 'B' },
      { id: '2', eventCode: 'alarm.a', name: 'A' },
      { id: '3', eventCode: 'alarm.a', name: '重复' },
    ] as Row[]);
    expect(options).toEqual([
      { value: 'alarm.a', label: 'A（alarm.a）' },
      { value: 'alarm.b', label: 'B（alarm.b）' },
    ]);
    expect(conditionValueOptions('noticeType', [])).toHaveLength(2);
    expect(conditionValueOptions('noticeSeq', [])[0]).toEqual({ value: '1', label: '第 1 级' });
  });
});

describe('左部消息多选与范围参数', () => {
  it('切换选中态：选中追加、再点移除，不改入参', () => {
    const initial = ['1', '2'];
    expect(toggleMessageSelection(initial, '3')).toEqual(['1', '2', '3']);
    expect(toggleMessageSelection(initial, '1')).toEqual(['2']);
    expect(initial).toEqual(['1', '2']);
  });

  it('消息范围参数：空选择不带任何条件，多选走 IN 列表', () => {
    expect(messageScopeParams([])).toEqual({});
    expect(messageScopeParams(['9', '7'])).toEqual({
      'message_id-op': 'il',
      'message_id-0': '9',
      'message_id-1': '7',
    });
  });

  it('目标唯一键由消息 + 类别 + 目标标识 + 条件决定', () => {
    const base = targetRuleKey('1', '2', 'u1', '');
    expect(targetRuleKey('1', '2', 'u1', '')).toBe(base);
    expect(targetRuleKey('9', '2', 'u1', '')).not.toBe(base);
    expect(targetRuleKey('1', '2', 'u1', '{"a":"1"}')).not.toBe(base);
    expect(targetRuleKey('1', '2', '', '')).not.toBe(base);
  });

  it('批量改渠道预填：仅当所有行渠道集合完全一致', () => {
    expect(commonChannelIds([['2', '1'], ['1', '2']])).toEqual(['2', '1']);
    expect(commonChannelIds([['1'], ['1', '2']])).toEqual([]);
    expect(commonChannelIds([[], []])).toEqual([]);
    expect(commonChannelIds([])).toEqual([]);
  });
});

describe('左部消息分类展示与过滤', () => {
  const categories = [
    { id: '3', code: 'locator_card', name: '遥控' },
    { id: '1060', code: 'telemetry', name: '遥测' },
    { id: '9', code: 'custom', name: '自定义' },
    { id: '2', code: 'alarm', name: '报警' },
    { id: '1', code: 'normal', name: '普通消息' },
  ] as Row[];

  it('消息分类按普通消息/报警/遥测/遥控排序，未知分类按名称排后且不改入参', () => {
    const sorted = sortMessageCategories(categories);
    expect(sorted.map((row) => row.code)).toEqual([
      'normal',
      'alarm',
      'telemetry',
      'locator_card',
      'custom',
    ]);
    expect(categories.map((row) => row.code)[0]).toBe('locator_card');
  });

  it('分类展示名与标识色', () => {
    expect(messageCategoryLabel(categories[1])).toBe('遥测');
    expect(messageCategoryLabel({ id: '7', name: '' } as Row)).toBe('7');
    expect(messageCategoryLabel(undefined)).toBe('未分类');
    expect(messageCategoryTone('normal')).toBe('neutral');
    expect(messageCategoryTone('alarm')).toBe('danger');
    expect(messageCategoryTone('telemetry')).toBe('info');
    expect(messageCategoryTone('locator_card')).toBe('violet');
    expect(messageCategoryTone('custom')).toBe('neutral');
  });

  it('消息列表过滤：来源、分类、关键字叠加生效，并按事件编码排序', () => {
    const messages = [
      { id: '1', eventSourceId: '1', categoryId: '2', eventCode: 'alarm.b', name: '禁入报警' },
      { id: '2', eventSourceId: '1', categoryId: '1', eventCode: 'normal.a', name: '系统公告' },
      { id: '3', eventSourceId: '2', categoryId: '2', eventCode: 'alarm.a', name: '滞留报警' },
      { id: '4', eventSourceId: '1', categoryId: '1060', eventCode: 'telemetry.x', name: '电量遥测' },
    ] as Row[];
    const ids = (rows: Row[]) => rows.map((row) => row.id);
    expect(ids(filterMessageList(messages, {}))).toEqual(['3', '1', '2', '4']);
    expect(ids(filterMessageList(messages, { categoryId: '2' }))).toEqual(['3', '1']);
    expect(ids(filterMessageList(messages, { categoryId: '2', sourceId: '1' }))).toEqual(['1']);
    expect(ids(filterMessageList(messages, { categoryId: '1060' }))).toEqual(['4']);
    expect(ids(filterMessageList(messages, { categoryId: '2', keyword: '滞留' }))).toEqual(['3']);
    expect(ids(filterMessageList(messages, { keyword: 'alarm' }))).toEqual(['3', '1']);
    expect(filterMessageList(messages, { categoryId: '3' })).toEqual([]);
  });
});

describe('左部消息事件分组筛选', () => {
  const groups = [
    { id: '12', eventSourceId: '1', code: 'g-b', name: 'B组' },
    { id: '11', eventSourceId: '1', code: 'g-a', name: 'A组', archived: true },
    { id: '21', eventSourceId: '2', code: 'g-c', name: 'C组' },
  ] as Row[];
  const sources = [
    { id: '1', name: '报警' },
    { id: '2', name: '数据检查' },
  ] as Row[];

  it('分组展示名：名称优先，其次编码，再次主键', () => {
    expect(eventGroupLabel(groups[0])).toBe('B组');
    expect(eventGroupLabel({ id: '9', code: 'code-9' } as Row)).toBe('code-9');
    expect(eventGroupLabel({ id: '9' } as Row)).toBe('9');
    expect(eventGroupLabel(undefined)).toBe('');
  });

  it('选了具体来源：只列该来源分组，归档标注，末尾补未分组', () => {
    expect(eventGroupFilterOptions(groups, sources, '1')).toEqual([
      { value: '11', label: 'A组（已归档）' },
      { value: '12', label: 'B组' },
      { value: UNGROUPED_EVENT_GROUP, label: '未分组' },
    ]);
    expect(eventGroupFilterOptions(groups, sources, '2')).toEqual([
      { value: '21', label: 'C组' },
      { value: UNGROUPED_EVENT_GROUP, label: '未分组' },
    ]);
  });

  it('全部来源：按来源分组列 optgroup，未知来源兜底，未分组仍在末尾', () => {
    const withOrphan = [...groups, { id: '31', eventSourceId: '9', name: '孤儿组' }] as Row[];
    const options = eventGroupFilterOptions(withOrphan, sources, '');
    expect(options[0]).toEqual({
      label: '报警',
      options: [
        { value: '11', label: 'A组（已归档）' },
        { value: '12', label: 'B组' },
      ],
    });
    expect(options[1]).toEqual({
      label: '数据检查',
      options: [{ value: '21', label: 'C组' }],
    });
    expect(options[2]).toEqual({
      label: '未知来源',
      options: [{ value: '31', label: '孤儿组' }],
    });
    expect(options[options.length - 1]).toEqual({ value: UNGROUPED_EVENT_GROUP, label: '未分组' });
  });

  it('消息列表过滤：事件分组、未分组与来源/分类/关键字叠加生效', () => {
    const messages = [
      { id: '1', eventSourceId: '1', categoryId: '2', eventGroupId: '11', eventCode: 'alarm.b', name: '禁入报警' },
      { id: '2', eventSourceId: '1', categoryId: '1', eventCode: 'normal.a', name: '系统公告' },
      { id: '3', eventSourceId: '2', categoryId: '2', eventGroupId: '21', eventCode: 'alarm.a', name: '滞留报警' },
      { id: '4', eventSourceId: '1', categoryId: '1060', eventGroupId: '12', eventCode: 'telemetry.x', name: '电量遥测' },
    ] as Row[];
    const ids = (rows: Row[]) => rows.map((row) => row.id);
    expect(ids(filterMessageList(messages, { eventGroupId: '11' }))).toEqual(['1']);
    expect(ids(filterMessageList(messages, { eventGroupId: UNGROUPED_EVENT_GROUP }))).toEqual(['2']);
    expect(ids(filterMessageList(messages, { eventGroupId: '12', sourceId: '1' }))).toEqual(['4']);
    expect(filterMessageList(messages, { eventGroupId: '11', sourceId: '2' })).toEqual([]);
    expect(ids(filterMessageList(messages, { eventGroupId: UNGROUPED_EVENT_GROUP, keyword: '公告' }))).toEqual(['2']);
  });

  it('来源切换校正事件分组：不属于新来源的分组清空，未分组保留', () => {
    expect(reconcileEventGroupFilter('11', groups, '1')).toBe('11');
    expect(reconcileEventGroupFilter('11', groups, '2')).toBe('');
    expect(reconcileEventGroupFilter('21', groups, '')).toBe('21');
    expect(reconcileEventGroupFilter(UNGROUPED_EVENT_GROUP, groups, '2')).toBe(UNGROUPED_EVENT_GROUP);
    expect(reconcileEventGroupFilter('', groups, '2')).toBe('');
  });
});
