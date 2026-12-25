import { describe, expect, it } from 'vitest';
import type { Row } from '../api/types';
import {
  buildMatchLabels,
  conditionValueOptions,
  defaultTargetMode,
  describeCondition,
  modesForCategory,
  parseConditions,
  splitTargetKeys,
  targetModeOf,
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
    expect(parseConditions('{"policyCode":"alarm.dtw.sos","alertLevelId":84}')).toEqual({
      rows: [
        { key: 'policyCode', value: 'alarm.dtw.sos' },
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
    expect(buildMatchLabels([{ key: 'timeoutKind', value: 'unconfirmed' }])).toEqual({
      ok: true,
      matchLabels: '{"timeoutKind":"unconfirmed"}',
    });
  });

  it('缺值、缺键、重复键都报错', () => {
    expect(buildMatchLabels([{ key: 'timeoutKind', value: ' ' }]).ok).toBe(false);
    expect(buildMatchLabels([{ key: ' ', value: 'unconfirmed' }]).ok).toBe(false);
    expect(
      buildMatchLabels([
        { key: 'timeoutKind', value: 'unconfirmed' },
        { key: 'timeoutKind', value: 'unhandled' },
      ]).ok,
    ).toBe(false);
  });

  it('展示时把 policyCode / timeoutKind 翻成可读文本', () => {
    const messages = [{ id: '1', eventCode: 'alarm.dtw.sos', name: 'SOS 报警' }] as Row[];
    expect(describeCondition({ key: 'policyCode', value: 'alarm.dtw.sos' }, messages)).toEqual({
      label: '事件编码',
      value: 'SOS 报警',
      raw: 'policyCode=alarm.dtw.sos',
    });
    expect(describeCondition({ key: 'timeoutKind', value: 'unconfirmed' }, messages).value).toBe(
      '超时未确认',
    );
    expect(describeCondition({ key: 'customKey', value: 'v' }, messages)).toMatchObject({
      label: 'customKey',
      value: 'v',
    });
  });

  it('条件值候选：policyCode 用全部消息事件编码并带名称', () => {
    const options = conditionValueOptions('policyCode', [
      { id: '1', eventCode: 'alarm.b', name: 'B' },
      { id: '2', eventCode: 'alarm.a', name: 'A' },
      { id: '3', eventCode: 'alarm.a', name: '重复' },
    ] as Row[]);
    expect(options).toEqual([
      { value: 'alarm.a', label: 'A（alarm.a）' },
      { value: 'alarm.b', label: 'B（alarm.b）' },
    ]);
    expect(conditionValueOptions('timeoutKind', [])).toHaveLength(2);
  });
});