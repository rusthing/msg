/**
 * 模板与 JSON 校验的单元测试。
 *
 * 运行：`pnpm test`（Vitest，与其它前端端一致）。
 *
 * 注意：`src/utils/validation.ts` 通过 `@/lib/template-editor` 引用共享模板编辑器，
 * 依赖 Vite/TS 的路径别名，因此只能用 Vitest 跑；Node 内置 `node --test` 不解析
 * tsconfig paths，会直接报 ERR_MODULE_NOT_FOUND。
 */

import { describe, expect, it } from 'vitest';
import {
  validateJsonTemplate,
  validateJsonText,
  validateTemplate,
} from './validation';

describe('模板占位符', () => {
  it('合法占位符与过滤器链', () => {
    expect(validateTemplate('你好 {{name}}')).toBeNull();
    expect(validateTemplate('你好 ${name}')).toBeNull();
    expect(validateTemplate('{{name:trim|truncate(10)}}')).toBeNull();
    expect(validateTemplate('{{amount:fixed(2)}}')).toBeNull();
    expect(validateTemplate('{{phone:mask(3,4)}}')).toBeNull();
    expect(validateTemplate('{{time:time}}')).toBeNull();
    expect(validateTemplate('JSON 对象 {"k": 1} 不是占位符')).toBeNull();
    expect(validateTemplate('')).toBeNull();
  });

  it('未闭合占位符', () => {
    expect(validateTemplate('{{name') ?? '').toMatch(/未闭合/);
    expect(validateTemplate('${name') ?? '').toMatch(/未闭合/);
    expect(validateTemplate('{{name:trim(10}}') ?? '').toMatch(/右括号/);
  });

  it('识别旧单花括号语法', () => {
    expect(validateTemplate('{name}') ?? '').toMatch(/旧语法/);
    expect(validateTemplate('{eventCode:json}') ?? '').toMatch(/旧语法/);
  });

  it('拒绝未知过滤器与非法变量名', () => {
    expect(validateTemplate('{{name:date}}') ?? '').toMatch(/未知过滤器/);
    expect(validateTemplate('{{user-name}}') ?? '').toMatch(/变量名/);
  });

  it('校验过滤器参数个数', () => {
    expect(validateTemplate('{{name:json(foo)}}') ?? '').toMatch(/不接受参数/);
    expect(validateTemplate('{{name:default}}') ?? '').toMatch(/需要参数/);
    expect(validateTemplate('{{name:truncate}}') ?? '').toMatch(/需要参数/);
    expect(validateTemplate('{{name:time(YYYY-MM-DD)}}')).toBeNull();
  });
});

describe('JSON 校验', () => {
  it('JSON 文本', () => {
    expect(validateJsonText('')).toBeNull();
    expect(validateJsonText('{"token": ""}')).toBeNull();
    expect(validateJsonText('[1, 2, 3]')).toBeNull();
    expect(validateJsonText('{"token": }') ?? '').toMatch(/JSON 格式不正确/);
  });

  it('JSON 模板把占位符按 JSON 值代入', () => {
    expect(
      validateJsonTemplate('{"eventCode": {{eventCode:json}}, "at": {{businessTriggerMs}}}'),
    ).toBeNull();
    expect(validateJsonTemplate('{"title": "{{title}}"}')).toBeNull();
    expect(validateJsonTemplate('{"title": "{{title:json}}"}') ?? '').toMatch(/JSON 模板不合法/);
    expect(validateJsonTemplate('{"title": {{title:json}') ?? '').toMatch(/未闭合/);
    expect(validateJsonTemplate('{"title": {{title:json}}') ?? '').toMatch(/JSON 模板不合法/);
    expect(validateJsonTemplate('{eventCode:json}') ?? '').toMatch(/旧语法/);
  });
});
