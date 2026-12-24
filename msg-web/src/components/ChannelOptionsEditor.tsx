/** 渠道配置图形化编辑器；未登记类型与损坏 JSON 保留原始 JSON 兜底。 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Hint, Input, Select, Switch, Textarea } from '@/components/ui/primitives';
import { JsonEditor } from '@/components/ui/JsonEditor';
import { channelOptionSchema } from '../lib/channel-options';
import type { ChannelOptionField } from '../lib/channel-options';

interface ChannelOptionsEditorProps {
  value?: string;
  onChange?: (value: string) => void;
  channelType?: string;
}

function parseOptions(text: string): { obj: Record<string, unknown>; error?: string } {
  if (!text.trim()) return { obj: {} };
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { obj: {}, error: '渠道配置必须是 JSON 对象' };
    }
    return { obj: parsed as Record<string, unknown> };
  } catch {
    return { obj: {}, error: 'JSON 格式不正确，请切到「原始 JSON」修正' };
  }
}

function JsonObjectField({
  field,
  value,
  onChange,
}: {
  field: ChannelOptionField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const serialized = value === undefined ? '' : JSON.stringify(value, null, 2);
  const [text, setText] = useState(serialized);
  const [error, setError] = useState('');
  const emitted = useRef(serialized);

  useEffect(() => {
    if (serialized === emitted.current) return;
    setText(serialized);
    setError('');
    emitted.current = serialized;
  }, [serialized]);

  const handleChange = (next: string) => {
    setText(next);
    if (!next.trim()) {
      setError('');
      emitted.current = '';
      onChange(undefined);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(next);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError('必须是 JSON 对象');
        return;
      }
      setError('');
      emitted.current = JSON.stringify(parsed, null, 2);
      onChange(parsed);
    } catch {
      setError('JSON 格式不正确');
    }
  };

  return (
    <div className="flex w-full flex-col gap-1">
      <Textarea
        className="msg-json-editor"
        rows={field.rows ?? 3}
        spellCheck={false}
        placeholder={field.placeholder}
        value={text}
        onChange={(event) => handleChange(event.target.value)}
      />
      {error ? <span className="text-[11.5px] text-danger">{error}</span> : field.tip ? (
        <span className="text-[11.5px] text-muted">{field.tip}</span>
      ) : null}
    </div>
  );
}

export default function ChannelOptionsEditor({ value = '', onChange, channelType }: ChannelOptionsEditorProps) {
  const schema = channelOptionSchema(channelType);
  const { obj, error } = useMemo(() => parseOptions(value), [value]);
  const currentProvider = typeof obj.provider === 'string' ? obj.provider : '';
  const fields = useMemo(() => {
    if (!schema) return [];
    return schema.fields.filter(
      (field) => !field.showFor || field.showFor.includes(currentProvider),
    );
  }, [schema, currentProvider]);
  const extraKeys = useMemo(() => {
    if (!schema) return [];
    const known = new Set(schema.fields.map((field) => field.key));
    return Object.keys(obj).filter((key) => !known.has(key));
  }, [obj, schema]);

  const write = (key: string, next: unknown) => {
    const draft: Record<string, unknown> = { ...obj };
    if (next === undefined) delete draft[key];
    else draft[key] = next;
    onChange?.(Object.keys(draft).length === 0 ? '' : JSON.stringify(draft, null, 2));
  };

  /** 切换平台：清掉上一个平台专属字段，只保留公共项与新平台字段 */
  const writeProvider = (next: string) => {
    if (!schema) return;
    const allowed = new Set(
      schema.fields
        .filter((field) => !field.showFor || field.showFor.includes(next))
        .map((field) => field.key),
    );
    const draft: Record<string, unknown> = Object.fromEntries(
      Object.entries(obj).filter(([key]) => allowed.has(key)),
    );
    if (next) draft.provider = next;
    else delete draft.provider;
    onChange?.(Object.keys(draft).length === 0 ? '' : JSON.stringify(draft, null, 2));
  };

  const renderControl = (field: ChannelOptionField) => {
    const current = obj[field.key];
    switch (field.kind) {
      case 'number':
        return (
          <Input
            type="number"
            className="w-full"
            min={field.min}
            max={field.max}
            placeholder={field.placeholder}
            value={typeof current === 'number' ? current : ''}
            onChange={(event) => write(field.key, event.target.value === '' ? undefined : Number(event.target.value))}
          />
        );
      case 'bool':
        return (
          <div className="flex items-center gap-2">
            <Switch
              checked={Boolean(current)}
              onChange={(checked) => write(field.key, checked)}
              label={field.label}
              size="sm"
            />
            <span className="text-[11.5px] text-muted">{current === undefined ? `默认：${field.placeholder ?? '否'}` : ''}</span>
          </div>
        );
      case 'select':
        return (
          <Select
            value={typeof current === 'string' ? current : ''}
            onChange={(event) =>
              field.key === 'provider'
                ? writeProvider(event.target.value)
                : write(field.key, event.target.value || undefined)
            }
            aria-label={field.label}
          >
            <option value="">{field.placeholder ?? '默认'}</option>
            {(field.options ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        );
      case 'secret':
        return (
          <Input
            type="password"
            autoComplete="off"
            placeholder={field.placeholder}
            value={typeof current === 'string' ? current : ''}
            onChange={(event) => write(field.key, event.target.value)}
          />
        );
      case 'textarea':
        return (
          <Textarea
            className="msg-json-editor"
            rows={field.rows ?? 3}
            spellCheck={false}
            placeholder={field.placeholder}
            value={typeof current === 'string' ? current : ''}
            onChange={(event) => write(field.key, event.target.value)}
          />
        );
      case 'json':
        return <JsonObjectField field={field} value={current} onChange={(next) => write(field.key, next)} />;
      default:
        return (
          <Input
            autoComplete="off"
            placeholder={field.placeholder}
            value={typeof current === 'string' ? current : ''}
            onChange={(event) => write(field.key, event.target.value)}
          />
        );
    }
  };

  return (
    <div className="flex w-full flex-col gap-2">
      {!channelType && <Hint>先选择渠道类型，再配置这个渠道的参数。</Hint>}
      {channelType && !schema && (
        <Hint tone="warn">
          类型「{channelType}」没有内置表单。请用原始 JSON 配置；系统不支持该发送方式时，投递会提示「渠道未实现」。
        </Hint>
      )}
      {schema && <Hint>{schema.label}：{schema.desc}</Hint>}
      {schema && extraKeys.length > 0 && (
        <Hint tone="warn">
          <span>有 {extraKeys.length} 个键不属于「{channelType}」：{extraKeys.join('、')}。建议清理，避免误以为生效。</span>
          <Button
            size="xs"
            className="ml-2"
            onClick={() => onChange?.(JSON.stringify(Object.fromEntries(Object.entries(obj).filter(([key]) => !extraKeys.includes(key))), null, 2))}
          >
            清掉
          </Button>
        </Hint>
      )}
      {error && <Hint tone="danger">{error}；图形化表单暂不可用，避免覆盖已损坏的配置。</Hint>}

      {schema && !error && (
        <div className="grid grid-cols-1 gap-x-3 gap-y-2 md:grid-cols-2">
          {fields.map((field) => (
            <div key={field.key} className={field.kind === 'textarea' || field.kind === 'json' ? 'md:col-span-2' : undefined}>
              <label className="mb-1 block text-[12px] font-medium text-ink-soft">
                {field.label}
                {field.required ? <span className="ml-0.5 text-danger">*</span> : null}
              </label>
              {renderControl(field)}
              {field.tip && field.kind !== 'json' && field.kind !== 'textarea' ? (
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{field.tip}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <details className="rounded-lg border border-line px-3 py-2">
        <summary className="text-[12px] font-medium text-ink-soft">原始 JSON（高级）</summary>
        <div className="pt-2">
          <JsonEditor
            rows={8}
            placeholder='留空表示全部用默认值，如 {"token":"xxx"}'
            value={value}
            onChange={(next) => onChange?.(next)}
          />
        </div>
      </details>
    </div>
  );
}
