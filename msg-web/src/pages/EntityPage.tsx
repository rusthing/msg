/**
 * # 通用 CRUD 页面
 *
 * 14 张表的路由、分页参数、表单形状完全一致，差别只在字段，所以这里按 {@link EntityConfig}
 * 渲染一整套「筛选 + 列表 + 表单 + 详情」，每个实体的 `pages/*` 只剩一行配置。
 *
 * ## 三个和后端语义相关的注意点
 *
 * 1. **可选字段默认清空无效**：ModifyDto 用「字段不出现」表达「不改」。只有标了
 *    `nullable` 的模板字段会用「清空」按钮提交 JSON `null`，把列真正置为 NULL
 *    （后端 `#[crud_dto]` 给 `Option<String>` 挂了三态 serde）。其余字段留空仍是「不修改」。
 * 2. **`u64` 一律按字符串提交**：ID、`businessId`、时间戳在 JSON 里必须是字符串，
 *    输入框用文本 + 数字校验，不用 `InputNumber`（它会给出 number）。
 * 3. **筛选是等值匹配**：只有「关键字」走服务端模糊搜索，其余条件都是 `=`。
 *    时间范围筛选需要 QueryDto 支持区间参数，当前后端契约未提供，前端不伪造。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { Plus, RotateCcw, Search } from 'lucide-react';
import { Hint } from '@/components/ui/primitives';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Grid,
  Input,
  Modal,
  Row as AntRow,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from '../components/ui/compat';
import { useConfirm, useToast } from '@/components/ui/overlay';
import { AuditPasswordField, verifyAuditPassword } from '@/components/ui/audit-password';
import { Form, FormItem as FormField, type FormInstance, type FormRule } from '@/components/ui/form';
import type { ColumnsType } from '../components/table-types';
import { crudOf } from '../api/crud';
import { apiGetPage, type QueryParams } from '../api/client';
import type { Row as MsgRow } from '../api/types';
import BoolSwitch from '../components/BoolSwitch';
import ChannelOptionsEditor from '../components/ChannelOptionsEditor';
import { FieldTip } from '../components/FieldTip';
import { JsonEditor } from '@/components/ui/JsonEditor';
import JsonText from '../components/JsonText';
import { OptionButtons } from '@/components/ui/OptionButtons';
import SourceTabs, { ALL_SOURCES } from '../components/SourceTabs';
import { DicStatusTag as StatusTag } from '@/components/ui/DicStatusTag';
import TemplateEditor from '@/components/ui/TemplateEditor';
import type { DirectoryBundle } from '../api/directory';
import type { EntitySelectOption } from '../components/EntitySelect';
import { DirectoryPicker } from '../components/picker/directory-picker';
import type { EntityConfig, FieldConfig, RowActionContext } from '../entities';
import { dicOptions } from '../dic';
import {
  SpecTable,
  specColumnFilterParams,
  toSnake,
  type SpecColumn,
  type SpecColumnFilter,
  type SpecSort,
} from '../components/SpecTable';
import { orderByParam } from "../lib/table-sort";
import type { ColumnFilterValues } from '../components/crud/column-filter';
import { usePagedQuery } from '@/lib/usePagedQuery';
import { useDirectoryOptions } from '../hooks/useDirectoryOptions';
import { useEventSources } from '../hooks/useEventSources';
import { useRefOptions, type RefOptions } from '../hooks/useRefOptions';
import { EMPTY_TEXT, datetimeLocalToMs, errorMessage, formatMs, msToDatetimeLocal, orDash, prettyJson, shortId } from '@/lib/format';
import { validateJsonTemplate, validateJsonText, validateTemplate } from '../utils/validation';

/** 表单值：日期控件给 Dayjs，其余按原样存 */
type FormValues = Record<string, unknown>;

/** 筛选草稿：值是输入框/下拉给的原始类型 */
type FilterDraft = Record<string, string | number | boolean | undefined>;

/**
 * 列的默认列筛选口径。
 *
 * 只按「这一列的 kind 能不能翻译成一个数据库列条件」推断：外键、分类编码、
 * 模板/JSON 这类没有稳定等值语义的列不默认挂，需要时在实体元数据上显式声明。
 */
function defaultColumnFilter(field: FieldConfig): boolean | SpecColumnFilter | undefined {
  if (field.filter !== undefined) {
    return field.filter;
  }
  if (field.inTable === false) {
    return undefined;
  }
  switch (field.kind) {
    case 'text':
      return true;
    case 'bool':
      return { type: 'boolean', required: true };
    case 'dic':
      return field.dic?.length
        ? {
            options: field.dic.map((item) => ({ value: String(item.value), label: item.label })),
            required: field.required,
          }
        : undefined;
    case 'u64':
      return { type: 'number', required: field.required };
    case 'ms':
      return { type: 'datetime', precision: 'datetime', required: true };
    case 'select':
      return field.options?.length
        ? {
            options: field.options.map((option) =>
              typeof option === 'string' ? { value: option, label: option } : option,
            ),
            required: field.required,
          }
        : undefined;
    default:
      return undefined;
  }
}

/** 宽控件占满一行：多行文本、模板与 JSON 挤在半栏里没法编辑 */
function isWideField(field: FieldConfig): boolean {
  return (
    field.kind === 'textarea' ||
    field.kind === 'template' ||
    field.kind === 'jsonTemplate' ||
    field.kind === 'json' ||
    field.kind === 'channelOptions'
  );
}

/** 是否需要按字符串做 trim 校验（数字字典、布尔、时间不适用） */
function isTextLike(field: FieldConfig): boolean {
  return (
    field.kind === 'text' ||
    field.kind === 'textarea' ||
    field.kind === 'template' ||
    field.kind === 'jsonTemplate' ||
    field.kind === 'json' ||
    field.kind === 'channelOptions' ||
    field.kind === 'subject' ||
    field.kind === 'u64'
  );
}

/**
 * # 记录 → 表单值
 *
 * `ms` 字段从 `u64` 字符串转成 Dayjs（DatePicker 只认 Dayjs），布尔补齐默认值，
 * 其余原样塞进去；`Option` 字段缺失时留 `undefined`，控件显示占位符。
 */
function toFormValues(fields: FieldConfig[], record: MsgRow | null): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    if (field.inForm === false) {
      continue;
    }
    const raw = record?.[field.key];
    if (field.kind === 'ms') {
      values[field.key] = raw ? msToDatetimeLocal(String(raw)) : undefined;
    } else if (field.kind === 'bool') {
      values[field.key] = raw === undefined ? Boolean(field.defaultValue) : Boolean(raw);
    } else if (raw === undefined || raw === null) {
      values[field.key] = field.defaultValue;
    } else {
      values[field.key] = raw;
    }
  }
  return values;
}

/** 提交体的组装选项：区分新增/编辑，并判断用户是否动过某个字段 */
interface SubmitOptions {
  isAdd: boolean;
  isTouched: (key: string) => boolean;
}

/**
 * # 表单值 → 提交体
 *
 * - 新增时，`dbDefault` 字段没被用户动过就不提交，交给数据库默认值兜底；
 * - `ms`：Dayjs → 毫秒字符串（`u64`），日期控件清空时不提交；
 * - `bool`：始终提交（`false` 是有意义的值）；
 * - `nullable` 字段被用户动过且清空时提交 `null`（服务端会写成 SQL NULL）；
 * - 其余空串/`undefined` 跳过，交给服务端的 `Option` 语义。
 */
function toSubmitBody(
  fields: FieldConfig[],
  values: FormValues,
  options: SubmitOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.inForm === false || field.readOnly) {
      continue;
    }
    // 新增时状态字段保持缺省，让数据库的 DEFAULT 生效；用户改过才提交
    if (options.isAdd && field.dbDefault && !options.isTouched(field.key)) {
      continue;
    }
    const value = values[field.key];
    if (field.kind === 'ms') {
      if (value) {
        body[field.key] = datetimeLocalToMs(String(value));
      }
      continue;
    }
    if (field.kind === 'bool') {
      body[field.key] = Boolean(value);
      continue;
    }
    // 三态：没动过的空值跳过（= 不修改）；动过且清空 → 显式 null（= 置 NULL）。
    // 新增时列本来就是 NULL，不必多写一次。
    if (field.nullable && (value === null || value === '')) {
      if (!options.isAdd && options.isTouched(field.key)) {
        body[field.key] = null;
      }
      continue;
    }
    if (value === undefined || value === null || (value === '' && !field.allowEmptySubmit)) {
      continue;
    }
    body[field.key] = value;
  }
  return body;
}

/**
 * # 「模板」区域里单个 tab 的内容
 *
 * 外层 Tabs 用 `forceRender` 让三个 Form.Item 始终挂载，否则没点开过的那一页
 * 不会注册校验规则，保存时 `validateFields()` 会漏掉它。
 *
 * 「清空」直接把表单值设成 `null` 并标记 touched：`toSubmitBody` 据此区分
 * 「用户主动删除」与「字段没动过」，前者提交 `null` 由后端写成 SQL NULL。
 */
function TemplateTabPane({
  field,
  rules,
  children,
}: {
  field: FieldConfig;
  rules: FormRule[];
  children: ReactNode;
}) {
  const form = Form.useFormInstance();
  const value = Form.useWatch(field.key, form);
  const configured = value !== undefined && value !== null && String(value).trim() !== '';
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <Tag color={configured ? 'blue' : 'default'}>
          {configured ? '已配置' : '未配置（NULL）'}
        </Tag>
        <Button
          size="small"
          disabled={!configured}
          onClick={() => {
            form.setFields([{ name: field.key, value: null, touched: true, errors: [] }]);
          }}
        >
          清空（置 NULL）
        </Button>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          清空后保存会删除已保存的模板
        </Typography.Text>
      </div>
      <FormField
        name={field.key}
        rules={rules}
        // 输入过程中不校验，避免刚敲一个 `{` 就整片标红；失焦和保存时仍会校验
        validateTrigger={['onBlur']}
        style={{ marginBottom: 0 }}
      >
        <FieldTip tip={field.tip}>{children}</FieldTip>
      </FormField>
    </>
  );
}

/** # 长文本单元格：单行省略，悬停看全文 */
function LongText({ value }: { value: string }) {
  return (
    <Typography.Text className="msg-long-text" ellipsis={{ tooltip: value }}>
      {value}
    </Typography.Text>
  );
}

/** # 外键 ID → 名称（查不到就退回短 ID，完整 ID 放 tooltip） */
function refLabel(ref: RefOptions | undefined, value: unknown) {
  const id = value === undefined || value === null ? '' : String(value);
  const label = ref?.labels.get(id);
  if (label) {
    return <Tooltip title={`${label}（${id}）`}>{label}</Tooltip>;
  }
  const row = ref?.byId.get(id);
  const name = row?.name;
  if (typeof name === 'string' && name) {
    return <Tooltip title={`${name}（${id}）`}>{name}</Tooltip>;
  }
  const code = row?.code;
  if (typeof code === 'string' && code) {
    return <Tooltip title={`${code}（${id}）`}>{code}</Tooltip>;
  }
  if (!id) {
    return <span className="msg-mono">{EMPTY_TEXT}</span>;
  }
  return (
    <Tooltip title={id}>
      <span className="msg-mono">{shortId(id)}</span>
    </Tooltip>
  );
}

/** # 单元格渲染 */
function renderCell(
  field: FieldConfig,
  record: MsgRow,
  refOptions: Record<string, RefOptions>,
): ReactNode {
  const value = record[field.key];
  switch (field.kind) {
    case 'ms':
      return <span className="msg-mono msg-nowrap">{formatMs(value as string)}</span>;
    case 'bool':
      return value ? <Tag color="success">是</Tag> : <Tag>否</Tag>;
    case 'color': {
      const color = value === undefined || value === null ? '' : String(value);
      if (!color) {
        return EMPTY_TEXT;
      }
      const valid = /^#[0-9a-fA-F]{6}$/.test(color);
      return (
        <Space size={6}>
          {valid ? <span className="msg-color-swatch" style={{ backgroundColor: color }} /> : null}
          <span className="msg-mono">{color}</span>
        </Space>
      );
    }
    case 'dic':
      return <StatusTag dic={field.dic ?? []} value={value as number} />;
    case 'ref':
      return refLabel(field.ref ? refOptions[field.ref] : undefined, value);
    case 'json':
    case 'channelOptions':
      return <JsonText value={value} />;
    case 'textarea':
    case 'template':
    case 'jsonTemplate':
      return value ? <LongText value={String(value)} /> : EMPTY_TEXT;
    case 'u64': {
      if (value === undefined || value === null || value === '') {
        return field.emptyLabel ?? EMPTY_TEXT;
      }
      const text = orDash(value as string);
      return (
        <Tooltip title={text}>
          <span className="msg-mono">{shortId(text)}</span>
        </Tooltip>
      );
    }
    default:
      if (field.emptyLabel && (value === undefined || value === null || value === '')) {
        return field.emptyLabel;
      }
      return orDash(value as string);
  }
}

/**
 * # 详情里的字段值
 *
 * 与表格的差别在长文本和 ID：JSON 展开成格式化文本、模板原样铺开、ID 保留完整值并可复制。
 */
function renderDetailValue(
  field: FieldConfig,
  record: MsgRow,
  refOptions: Record<string, RefOptions>,
): ReactNode {
  const value = record[field.key];
  if (field.kind === 'json' || field.kind === 'channelOptions') {
    return value ? <pre className="msg-json-view">{prettyJson(String(value))}</pre> : EMPTY_TEXT;
  }
  if (field.kind === 'textarea' || field.kind === 'template' || field.kind === 'jsonTemplate') {
    return value ? <pre className="msg-text-view">{String(value)}</pre> : EMPTY_TEXT;
  }
  if (field.kind === 'u64') {
    const text = orDash(value as string);
    if (text === EMPTY_TEXT) {
      return EMPTY_TEXT;
    }
    return (
      <Typography.Text className="msg-mono msg-break" copyable>
        {text}
      </Typography.Text>
    );
  }
  return renderCell(field, record, refOptions);
}

/** 分类筛选的内部值：来源 ID + 稳定 code；仅用于在字典里定位节点，不会作为查询值提交。 */
const CATEGORY_TOKEN_SEP = '\u001f';

function categorySourceId(row: MsgRow): string {
  return row.eventSourceId === undefined || row.eventSourceId === null ? '' : String(row.eventSourceId);
}

function categoryToken(row: MsgRow): string {
  return `${categorySourceId(row)}${CATEGORY_TOKEN_SEP}${String(row.code ?? '')}`;
}

function parseCategoryToken(token: string): { sourceId: string; code: string } {
  const at = token.indexOf(CATEGORY_TOKEN_SEP);
  if (at < 0) {
    return { sourceId: '', code: token };
  }
  return { sourceId: token.slice(0, at), code: token.slice(at + 1) };
}

interface CategoryFilterOption {
  value: string;
  label: string;
}

/** 来源 / 分类名称路径（带层级缩进），末尾附稳定 code，便于确认快照匹配值。 */
function buildCategoryFilterOptions(
  rows: MsgRow[],
  sources: MsgRow[],
  activeSourceId: string,
): CategoryFilterOption[] {
  const sourceNames = new Map(
    sources.map((source) => [String(source.id), String(source.name || source.code || source.id)]),
  );
  const bySourceAndCode = new Map<string, MsgRow>();
  for (const row of rows) {
    const code = String(row.code ?? '');
    if (code) {
      bySourceAndCode.set(`${categorySourceId(row)}${CATEGORY_TOKEN_SEP}${code}`, row);
    }
  }

  const pathNames = (row: MsgRow): string[] => {
    const names: string[] = [];
    let current: MsgRow | undefined = row;
    const visited = new Set<string>();
    while (current) {
      const code = String(current.code ?? '');
      const key = `${categorySourceId(current)}${CATEGORY_TOKEN_SEP}${code}`;
      if (visited.has(key)) {
        break;
      }
      visited.add(key);
      names.unshift(String(current.name || code));
      const parentCode: string = current.parentCode ? String(current.parentCode) : '';
      current = parentCode
        ? bySourceAndCode.get(`${categorySourceId(current)}${CATEGORY_TOKEN_SEP}${parentCode}`)
        : undefined;
    }
    return names;
  };

  return rows
    .filter((row) => {
      const sourceId = categorySourceId(row);
      // 全局兼容分类在「全部来源」下可选；进入具体来源后只看该来源的分类。
      return !activeSourceId || sourceId === activeSourceId;
    })
    .map((row) => {
      const sourceId = categorySourceId(row);
      const sourceName = sourceId ? sourceNames.get(sourceId) ?? sourceId : '全局兼容';
      const path = pathNames(row);
      const depth = Math.max(0, path.length - 1);
      const code = String(row.code ?? '');
      return {
        value: categoryToken(row),
        label: `${sourceName} / ${'　'.repeat(depth)}${path.join(' / ')}（${code}）`,
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label));
}

/** 按选中节点的 treeCode 展开同来源子孙；无 treeCode 的全局/历史节点只匹配自身 code。 */
function categorySubtreeCodes(
  rows: MsgRow[],
  token: string,
): { sourceId: string; codes: string[] } {
  const picked = parseCategoryToken(token);
  const selected = rows.find(
    (row) => categorySourceId(row) === picked.sourceId && String(row.code ?? '') === picked.code,
  );
  if (!selected) {
    return { sourceId: picked.sourceId, codes: picked.code ? [picked.code] : [] };
  }
  const prefix = selected.treeCode ? String(selected.treeCode) : '';
  const sameSource = rows.filter((row) => categorySourceId(row) === picked.sourceId);
  const codes = sameSource
    .filter((row) => {
      const code = String(row.code ?? '');
      if (!code) {
        return false;
      }
      if (code === picked.code) {
        return true;
      }
      const treeCode = row.treeCode ? String(row.treeCode) : '';
      const extraLength = treeCode.length - prefix.length;
      return Boolean(
        prefix &&
          extraLength > 0 &&
          extraLength % 3 === 0 &&
          treeCode.startsWith(prefix),
      );
    })
    .map((row) => String(row.code));
  return { sourceId: picked.sourceId, codes: [...new Set(codes)] };
}

/** 把外键选项折成选择面板需要的目录结构：无左树、无分组，只有可搜索的表格行。 */
function refBundle(options: EntitySelectOption[]): DirectoryBundle {
  const entries = options
    .filter((option) => option.value !== '')
    .map((option) => ({
      id: option.value,
      name: option.label,
      label: option.label,
      detail: option.detail ?? `#${option.value}`,
      enabled: !option.disabled,
    }));
  return { entries, tree: [], groupsByEntry: new Map() };
}

interface DependentRefPickerProps {
  field: FieldConfig;
  form: FormInstance<FormValues>;
  ref?: RefOptions;
  value?: string | null;
  onChange?: (value: string) => void;
}

/** 按 dependsOn 对应的来源字段过滤外键；当前已选值始终保留，历史数据不会“丢名”。 */
function DependentRefPicker({ field, form, ref, value, onChange }: DependentRefPickerProps) {
  const dependency = Form.useWatch(field.dependsOn!, form);
  const current = value === undefined || value === null ? '' : String(value);
  const allOptions = (ref?.options ?? []) as EntitySelectOption[];
  const options = useMemo(() => {
    const dependencyId = dependency === undefined || dependency === null ? '' : String(dependency);
    return allOptions.filter((option) => {
      // 已保存的当前值（包括归档、旧全局分类）始终可见；只有重新选择时才限制范围
      if (option.value === current) {
        return true;
      }
      const row = ref?.byId.get(option.value);
      if (row?.archived === true) {
        return false;
      }
      if (!dependencyId) {
        return true;
      }
      const sourceId = row?.[field.dependsOn!];
      // 空来源是升级前的全局兼容分类，仍允许用于新消息，避免旧部署无法新增定义。
      if (sourceId === undefined || sourceId === null || sourceId === '') {
        return true;
      }
      return String(sourceId) === dependencyId;
    });
  }, [allOptions, current, dependency, field.dependsOn, ref?.byId]);

  return (
    <DirectoryPicker
      bundle={refBundle(options)}
      loading={ref?.loading}
      title={`选择${field.label}`}
      placeholder={`请选择${field.label}`}
      nameLabel={field.label}
      emptyText={dependency ? '该来源下还没有可选分类' : '还没有可选记录'}
      value={value}
      onChange={onChange}
    />
  );
}

export interface EntityPageProps {
  config: EntityConfig;
  /**
   * 固定查询条件（主从页里子表按外键过滤）：查询时强制带上，筛选区与表单里
   * 对应的字段隐藏，新增时自动写入提交体。普通实体页不传。
   */
  fixedFilters?: QueryParams;
  /** 单选模式：表格左侧出现单选框，点击行也能选中，用于「选主记录 → 看子记录」 */
  selectable?: {
    selectedId?: string;
    onSelect: (row: MsgRow) => void;
  };
  /** 分区标题（合并维护页里区分上下两块） */
  sectionTitle?: ReactNode;
  /** 删除成功回调：主表删除当前选中行时，外层据此清空子表选择 */
  onDeleted?: (row: MsgRow) => void;
}

export default function EntityPage({
  config,
  fixedFilters,
  selectable,
  sectionTitle,
  onDeleted,
}: EntityPageProps) {
  const toast = useToast();
  const confirmAction = useConfirm();
  const screens = Grid.useBreakpoint();
  // 首帧 breakpoint 还没算出来，按桌面处理；窄屏下再取消操作列固定，避免固定列吃掉大半屏
  const isDesktop = screens.lg !== false;
  const api = useMemo(() => crudOf(config.path), [config.path]);
  const fixedKeys = useMemo(() => Object.keys(fixedFilters ?? {}), [fixedFilters]);

  const { data, loading, error, pageNum, pageSize, search, reload, setPageNum, setPageSize } =
    usePagedQuery<MsgRow>(
      (params) =>
        // 列表一律走 `search/page`：列筛选（`字段-op`）、排序、关键字都由服务端算，
        // 只有实体显式声明 `searchEndpoint: false` 时才回退到等值 `/page`。
        config.searchEndpoint === false
          ? api.page(params)
          : apiGetPage<MsgRow>(`${config.path}/search/page`, params),
      // 首屏也要带默认排序，否则第一页与「查询」之后的顺序不一致
      {
        ...fixedFilters,
        ...(config.defaultOrderBy ? { _orderBy: config.defaultOrderBy } : {}),
      },
      10,
      // 每个实体的列表各用一个 key：共用缓存会串页（同条件下 B 实体拿到 A 实体的数据）
      `msg-entity-page:${config.path}`,
    );

  const { sources: eventSources } = useEventSources();
  const sourceField = config.sourceField;
  const [activeSourceId, setActiveSourceId] = useState(ALL_SOURCES);

  const [draft, setDraft] = useState<FilterDraft>({});
  /** 表头列筛选：与分页、排序一起发给服务端，页面不对一页数据做本地过滤。 */
  const [columnFilters, setColumnFilters] = useState<ColumnFilterValues>({});
  /** 列头三态排序（服务端 `_orderBy`）：null 表示用实体的默认排序 */
  const [sorts, setSorts] = useState<SpecSort[]>([]);
  /** 关键字是输入框，只有它需要防抖；下拉/开关类条件仍然即改即查 */
  const keywordTimer = useRef<number | null>(null);
  const [keyword, setKeyword] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<MsgRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<MsgRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MsgRow | null>(null);
  const [auditPassword, setAuditPassword] = useState('');
  const [auditError, setAuditError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [form] = Form.useForm<FormValues>();
  const channelTypeValue = Form.useWatch('channelType', form);

  /** 表单里出现的外键，一次性把选项拉齐 */
  const refKeys = useMemo(
    () =>
      config.fields
        .filter(
          (field) =>
            (field.kind === 'ref' || field.kind === 'categoryCode') &&
            field.ref &&
            !fixedKeys.includes(field.key),
        )
        .map((field) => field.ref!),
    [config.fields, fixedKeys],
  );
  // 当前页记录一并交给选项层：批量映射没覆盖到的外键 ID 会按主键补查，
  // 避免生产环境「消息类别」这类列退化成一串短 ID
  const refOptions = useRefOptions(refKeys, data.list, config.fields);

  /**
   * 目标主体字段的目录来源：由同表单的类别字段（如消息目标的「目标类别」）
   * 取出类别编码，再映射到用户 / 角色 / 组织目录。
   */
  const subjectField = useMemo(
    () => config.fields.find((field) => field.kind === 'subject'),
    [config.fields],
  );
  const subjectByField = useMemo(
    () => config.fields.find((field) => field.key === subjectField?.subjectBy),
    [config.fields, subjectField],
  );
  const subjectByValue = Form.useWatch(subjectField?.subjectBy ?? '__subject_by_none__', form);
  const subjectCategoryRow =
    subjectByField?.ref && subjectByValue !== undefined && subjectByValue !== null
      ? refOptions[subjectByField.ref]?.byId.get(String(subjectByValue))
      : undefined;
  const subjectCategoryCode = subjectCategoryRow ? String(subjectCategoryRow.code ?? '') : '';
  const subjectSource = subjectCategoryCode
    ? subjectField?.subjectSources?.[subjectCategoryCode]
    : undefined;
  const directory = useDirectoryOptions(subjectSource, formOpen);

  // 类别声明了「目标标识键」时，标识由事件标签决定，配置里不保存历史值
  const subjectTargetKeys =
    subjectCategoryRow && subjectCategoryRow.targetKeys
      ? String(subjectCategoryRow.targetKeys).trim()
      : '';
  useEffect(() => {
    if (formOpen && subjectField && subjectTargetKeys) {
      form.setFieldValue(subjectField.key, '');
    }
  }, [formOpen, subjectTargetKeys, subjectField, form]);

  /** 筛选区同样按「目标类别」切换目录，让筛选里的目标标识也能选 */
  const filterSubjectByValue = subjectByField ? draft[subjectByField.key] : undefined;
  const filterCategoryRow =
    subjectByField?.ref && filterSubjectByValue !== undefined && filterSubjectByValue !== null
      ? refOptions[subjectByField.ref]?.byId.get(String(filterSubjectByValue))
      : undefined;
  const filterCategoryCode = filterCategoryRow ? String(filterCategoryRow.code ?? '') : '';
  const filterSubjectSource = filterCategoryCode
    ? subjectField?.subjectSources?.[filterCategoryCode]
    : undefined;
  const filterDirectory = useDirectoryOptions(filterSubjectSource, true);

  const searchFields = useMemo(
    () =>
      config.fields.filter(
        (field) =>
          field.searchable && !fixedKeys.includes(field.key) && field.key !== config.sourceField,
      ),
    [config.fields, fixedKeys, config.sourceField],
  );
  const formFields = useMemo(
    () => config.fields.filter((field) => field.inForm !== false && !fixedKeys.includes(field.key)),
    [config.fields, fixedKeys],
  );
  /** 成组模板字段抽出来放进「模板」Card 的 Tabs，其余字段仍按两列平铺 */
  const templateFields = useMemo(
    () => formFields.filter((field) => field.templateGroup),
    [formFields],
  );
  const normalFields = useMemo(
    () => formFields.filter((field) => !field.templateGroup),
    [formFields],
  );
  const [activeTemplateTab, setActiveTemplateTab] = useState('');

  /** 把草稿 + 关键字翻成 QueryDto 的查询参数；空值不传，避免变成等值条件 */
  /**
   * 列表列定义的最新引用：`applyFilters` 与列定义之间存在先后顺序，
   * 用 ref 取最新一份，避免为了顺序把列定义提前。
   */
  const columnsRef = useRef<SpecColumn<MsgRow>[]>([]);

  /**
   * 查询参数键：`search/page` 的 Bean Searcher 只认实体列名（snake_case），
   * 驼峰业务键发过去不报错也不生效，必须在这里统一转换。
   */
  const paramKey = (key: string) => (config.searchEndpoint === false ? key : toSnake(key));

  const applyFilters = (
    next: FilterDraft,
    nextKeyword: string,
    nextSourceId: string = activeSourceId,
    nextSorts: SpecSort[] = sorts,
    nextColumnFilters: ColumnFilterValues = columnFilters,
  ) => {
    const params: QueryParams = {
      // 固定条件始终跟着查询走，重置也删不掉（主从页的子表只属于当前主记录）
      ...fixedFilters,
      _keyword: nextKeyword.trim() || undefined,
      // 排序跟着条件一起走：用户点了列头就用点的那一列，否则用实体默认排序
      _orderBy: orderByParam(nextSorts, config.defaultOrderBy ?? ""),
    };
    // 来源页签是顶层条件：切换后覆盖筛选区里的同名字段，避免两个来源互相打架
    if (sourceField) {
      params[paramKey(sourceField)] = nextSourceId || undefined;
    }
    // 列筛选与分页同源：`字段-op` 由服务端翻译成条件，页面不再二次过滤当前页
    Object.assign(
      params,
      specColumnFilterParams(columnsRef.current, nextColumnFilters),
    );
    for (const field of searchFields) {
      if (field.key === sourceField) {
        continue;
      }
      const value = next[field.key];
      if (value === undefined || value === '') {
        continue;
      }
      const key = paramKey(field.key);
      if (field.kind === 'categoryCode') {
        const categoryRows = field.ref
          ? [...(refOptions[field.ref]?.byId.values() ?? [])]
          : [];
        const { sourceId, codes } = categorySubtreeCodes(categoryRows, String(value));
        if (codes.length) {
          // SearchParams 识别 camelCase 字段；IN 的每个值使用 field-N 槽位。
          params[`${key}-op`] = 'il';
          codes.forEach((code, index) => {
            params[`${key}-${index}`] = code;
          });
        } else {
          params[`${key}-op`] = 'af';
        }
        // 全部来源视图下，不同来源可能有相同 code；补上来源条件避免跨来源误命中。
        if (sourceId && sourceField) {
          params[paramKey(sourceField)] = sourceId;
        }
        continue;
      }
      // 原生 Select 给字符串；服务端 QueryDto 是 bool，转回去避免依赖 serde 的宽松解析
      params[key] = field.kind === 'bool' ? value === 'true' || value === true : value;
    }
    search(params);
  };

  const resetFilters = () => {
    setDraft({});
    setKeyword('');
    setColumnFilters({});
    setSorts([]);
    applyFilters({}, '', activeSourceId, [], {});
  };

  /** 来源切换立即重查；分类子树属于特定来源，必须清掉，其他条件保留并回到第 1 页 */
  const changeSource = (sourceId: string) => {
    const nextDraft = { ...draft };
    for (const field of searchFields) {
      if (field.kind === 'categoryCode') {
        nextDraft[field.key] = undefined;
      }
    }
    setDraft(nextDraft);
    setActiveSourceId(sourceId);
    applyFilters(nextDraft, keyword, sourceId);
  };

  /** 固定条件本身变了（如主从页切到另一条消息）：保留当前筛选，但按新条件重查 */
  const fixedSignature = JSON.stringify(fixedFilters ?? {});
  const lastFixed = useRef(fixedSignature);
  useEffect(() => {
    if (lastFixed.current === fixedSignature) {
      return;
    }
    lastFixed.current = fixedSignature;
    applyFilters(draft, keyword);
    // applyFilters/draft/keyword 每次渲染都是新的，这里只关心固定条件的签名
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedSignature]);

  /**
   * 把值灌进表单
   *
   * 表单的 `setFieldsValue` 泛型是 `RecursivePartial<Values>`，与这里的通用
   * `Record<string, unknown>` 对不上；值的形状由 `toFormValues` 保证，转一次类型即可。
   */
  const applyFormValues = (values: FormValues) => {
    form.setFieldsValue(values as never);
  };

  const openAdd = () => {
    setEditing(null);
    form.resetFields();
    applyFormValues(toFormValues(formFields, null));
    // 在某个来源下新增时默认挂该来源；用户仍可在表单里改，避免误挂到别处
    if (sourceField && activeSourceId) {
      form.setFieldValue(sourceField, activeSourceId);
    }
    setFormOpen(true);
  };

  const openEdit = (record: MsgRow) => {
    setEditing(record);
    form.resetFields();
    applyFormValues(toFormValues(formFields, record));
    setFormOpen(true);
  };

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch (info) {
      // 校验失败由 Form.Item 自己标红；若错在未点开的模板页，先切过去让用户看得见
      const errorFields = (info as { errorFields?: { name?: (string | number)[] }[] }).errorFields;
      const failedKey = errorFields?.[0]?.name?.[0];
      if (typeof failedKey === 'string' && templateFields.some((field) => field.key === failedKey)) {
        setActiveTemplateTab(failedKey);
      }
      return;
    }

    const body = {
      ...fixedFilters,
      ...toSubmitBody(formFields, values, {
        isAdd: !editing,
        isTouched: (key) => form.isFieldTouched(key),
      }),
    };
    setSaving(true);
    try {
      if (editing) {
        await api.modify({ ...body, id: editing.id });
        toast.success('修改成功');
      } else {
        await api.add(body);
        toast.success('新增成功');
      }
      setFormOpen(false);
      reload();
    } catch (reason) {
      toast.error(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (record: MsgRow) => {
    setAuditPassword('');
    setAuditError('');
    setDeleteTarget(record);
  };

  const confirmDelete = async () => {
    if (!deleteTarget || !auditPassword.trim()) return;
    setDeleting(true);
    setAuditError('');
    try {
      await verifyAuditPassword(auditPassword);
      await api.remove(deleteTarget.id);
      toast.success('删除成功');
      onDeleted?.(deleteTarget);
      setDeleteTarget(null);
      setAuditPassword('');
      reload();
    } catch (reason) {
      setAuditError(errorMessage(reason));
    } finally {
      setDeleting(false);
    }
  };

  /** 表格里直接切开关：只改这一个字段 */
  const toggleField = async (record: MsgRow, field: FieldConfig, next: boolean) => {
    await api.modify({ id: record.id, [field.key]: next });
    reload();
  };

  /**
   * 行内附加操作要用到的三件事
   *
   * 元数据只描述「这个动作是什么」，刷新 / 提示 / 确认必须由页面提供：
   * 那里才有 `usePagedQuery` 的 `reload`、统一 Toast 与确认框。
   */
  const rowActionContext: RowActionContext = {
    reload,
    notify: (type, text) => {
      if (type === 'success') {
        toast.success(text);
      } else {
        toast.error(text);
      }
    },
    confirm: async (options) => {
      const accepted = await confirmAction({
        title: options.title,
        description: options.content,
        confirmText: options.okText ?? '确定',
      });
      if (!accepted) return;
      try {
        await options.onOk();
      } catch {
        // 业务回调已给出具体错误；确认框已关闭，保留列表与记录状态供重试。
      }
    },
  };

  const columns = useMemo<ColumnsType<MsgRow>>(() => {
    const result: ColumnsType<MsgRow> = [];

    if (config.showId) {
      result.push({
        title: 'ID',
        dataIndex: 'id',
        width: 150,
        // 主键相当于序号列：保持最前并左固定
        fixed: 'left',
        render: (value: string) => (
          <Tooltip title={value}>
            <span className="msg-mono">{shortId(value)}</span>
          </Tooltip>
        ),
      });
    }

    // 启用类开关（启用 / 允许模拟）统一挪到「操作」列紧前面：状态操作离行尾
    // 按钮最近，与 alarm / dtw 等前端的列表一致。
    // 持久化已移出列表，只在编辑弹窗里改：它会改变消息链路语义，不该在列表上误触。
    const trailingSwitches: ColumnsType<MsgRow> = [];
    // 名称列是身份列：统一提到最前（ID 之后）并左固定，其余列保持元数据顺序
    let nameColumn: ColumnsType<MsgRow>[number] | undefined;

    for (const field of config.fields) {
      // 固定条件下这一列每行都一样（子表只属于当前主记录），不重复展示
      if (field.inTable === false || fixedKeys.includes(field.key)) {
        continue;
      }
      // `title` / `eventCode` / `code` 这类主键文案也是身份列（如投递记录的「标题」）
      const isNameColumn =
        field.key === 'name' ||
        field.key === 'title' ||
        /名称|姓名|标题/.test(field.label);
      const isTrailingSwitch =
        field.switchable && (field.key === 'enabled' || field.key === 'simEnabled');
      const center = field.kind === 'dic' || field.kind === 'bool';
      const columnFilter = defaultColumnFilter(field);
      const column: ColumnsType<MsgRow>[number] = {
        title: field.label,
        dataIndex: field.key,
        width: field.width,
        // 列筛选声明：控件与运算符由列类型/字典选项推断，参数随分页请求下发
        ...(columnFilter === undefined ? {} : { filter: columnFilter }),
        // 长文本由 LongText 自己处理省略与 tooltip，避免和 Table 的 ellipsis 叠加；
        // 单行文本统一交给 Table 省略（悬停显示完整值），避免 50 字编码把列撑破
        ellipsis: field.kind === 'text',
        align: center ? 'center' : undefined,
        render: (_: unknown, record: MsgRow) => {
          if (field.kind === 'bool' && field.switchable) {
            return (
              <span className="msg-switch-hit">
                <BoolSwitch
                  value={Boolean(record[field.key])}
                  onToggle={(next) => toggleField(record, field, next)}
                  onText={field.key === 'simEnabled' ? '允许' : '启用'}
                  offText={field.key === 'simEnabled' ? '禁止' : '停用'}
                />
              </span>
            );
          }
          return renderCell(field, record, refOptions);
        },
      };
      if (isNameColumn) {
        // 固定列必须有明确宽度
        column.fixed = 'left';
        column.width = column.width ?? 180;
        nameColumn = column;
      } else if (isTrailingSwitch) {
        // 开关列右固定，紧挨操作列；文字写在开关内部。窄屏下与操作列一起取消固定。
        column.fixed = isDesktop ? 'right' : undefined;
        column.width = column.width ?? 110;
        trailingSwitches.push(column);
      } else {
        result.push(column);
      }
    }

    if (nameColumn) {
      result.splice(config.showId ? 1 : 0, 0, nameColumn);
    }

    for (const extra of config.extraColumns ?? []) {
      result.push(extra);
    }

    if (!config.hideUpdateTime) {
      result.push({
        title: '更新时间',
        dataIndex: 'updateMs',
        width: 180,
        render: (value: string) => <span className="msg-mono msg-nowrap">{formatMs(value)}</span>,
      });
    }

    result.push(...trailingSwitches);

    result.push({
      title: '操作',
      key: 'actions',
      // 附加操作会多出一两个链接，150 塞不下四个就换行挤压，命中率很低
      width: config.extraActions ? 220 : 150,
      fixed: isDesktop ? 'right' : undefined,
      render: (_: unknown, record: MsgRow) => (
        <Space size={0} className="msg-table-actions">
          {config.extraActions?.(record, rowActionContext)}
          <Button type="link" size="small" onClick={() => setDetail(record)}>
            详情
          </Button>
          {!config.readOnly && (config.canEdit?.(record) ?? true) ? (
            <Button type="link" size="small" onClick={() => openEdit(record)}>
              编辑
            </Button>
          ) : null}
          {!config.readOnly && (config.canDelete?.(record) ?? true) ? (
            <Button type="link" size="small" danger onClick={() => handleDelete(record)}>
              删除
            </Button>
          ) : null}
        </Space>
      ),
    });

    return result;
    // 依赖里刻意不放 `api`：它按 path 记忆化，path 变了 config 也会变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, isDesktop, refOptions, fixedKeys]);

  // 列定义每次渲染都是新的，ref 指向最新一份，供 applyFilters 取字段映射
  columnsRef.current = columns as SpecColumn<MsgRow>[];

  const scrollX = useMemo(
    () =>
      columns.reduce((sum, column) => sum + (typeof column.width === 'number' ? column.width : 160), 0) +
      // 单选列由表格组件插入，算进横向滚动宽度，避免操作列被挤出可视区
      (selectable ? 48 : 0),
    [columns, selectable],
  );

  /** 筛选控件：等值匹配，控件类型跟着字段走 */
  const renderFilter = (field: FieldConfig) => {
    const value = draft[field.key];
    const common = { allowClear: true, className: 'msg-filter-control', placeholder: field.label };
    /**
     * 选择类控件改变即查询：先把 patch 合成完整的新草稿，再同时更新 state 与发请求。
     * 不能在 setDraft 的 updater 里读旧 draft（异步），必须显式用 nextDraft 查。
     */
    const commit = (patch: FilterDraft) => {
      const nextDraft = { ...draft, ...patch };
      setDraft(nextDraft);
      applyFilters(nextDraft, keyword);
    };

    if (field.kind === 'categoryCode') {
      const categoryRows = field.ref
        ? [...(refOptions[field.ref]?.byId.values() ?? [])]
        : [];
      const options = buildCategoryFilterOptions(categoryRows, eventSources, activeSourceId);
      return (
        <Select
          {...common}
          showSearch
          optionFilterProp="label"
          loading={field.ref ? refOptions[field.ref]?.loading : false}
          value={value === undefined || value === null ? undefined : String(value)}
          options={options}
          popupMatchSelectWidth={false}
          placeholder="事件分类（含子孙）"
          onChange={(next) => commit({ [field.key]: next || undefined })}
        />
      );
    }
    if (field.kind === 'select') {
      return (
        <Select
          {...common}
          value={value === undefined || value === null ? undefined : String(value)}
          options={field.options}
          onChange={(next) => commit({ [field.key]: next })}
        />
      );
    }
    if (field.kind === 'dic') {
      const options = dicOptions(field.dic ?? []);
      // 规范：0–1 个选项不渲染选择控件，2–5 个用按钮组，≥6 个仍用下拉。
      // 标了 `filterAsSelect` 的字段跳过这套规则，固定下拉（状态类枚举铺成按钮组太占地方）。
      if (options.length <= 1 && !field.filterAsSelect) {
        return <span className="msg-filter-static">{options[0]?.label ?? '无'}</span>;
      }
      if (options.length <= 5 && !field.filterAsSelect) {
        return (
          <div className="msg-filter-group">
            <span className="msg-filter-label">{field.label}</span>
            <OptionButtons<number>
              allowClear
              ariaLabel={field.label}
              value={value === undefined || value === null ? '' : Number(value)}
              options={options}
              onChange={(next) => commit({ [field.key]: next })}
              onClear={() => commit({ [field.key]: undefined })}
            />
          </div>
        );
      }
      return (
        <Select
          {...common}
          value={value as number | undefined}
          options={options}
          onChange={(next) => commit({ [field.key]: next })}
        />
      );
    }
    if (field.kind === 'ref') {
      const ref = field.ref ? refOptions[field.ref] : undefined;
      return (
        <DirectoryPicker
          className="msg-filter-control"
          bundle={refBundle((ref?.options ?? []) as EntitySelectOption[])}
          loading={ref?.loading}
          title={`筛选${field.label}`}
          placeholder={field.label}
          nameLabel={field.label}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(next) => {
            const patch: FilterDraft = { [field.key]: next || undefined };
            // 目标类别变了，旧的「目标标识」筛选条件不再适用
            if (subjectField?.subjectBy === field.key) {
              patch[subjectField.key] = undefined;
            }
            commit(patch);
          }}
        />
      );
    }
    if (field.kind === 'subject') {
      // 类别没选时先选类别；大屏 / 定位卡这类动态目标仍按业务标识手填
      if (!filterSubjectByValue) {
        return <Select disabled className="msg-filter-control" placeholder="请先选择目标类别" />;
      }
      if (!filterSubjectSource) {
        return (
          <Input
            allowClear
            className="msg-filter-control"
            placeholder={field.label}
            value={value as string | undefined}
            onChange={(event) => setDraft((prev) => ({ ...prev, [field.key]: event.target.value }))}
            onClear={() => commit({ [field.key]: undefined })}
            onPressEnter={() => applyFilters(draft, keyword)}
          />
        );
      }
      // 筛选区先选目标类别，再按类别从目录里选具体目标
      return (
        <DirectoryPicker
          className="msg-filter-control"
          bundle={filterDirectory.bundle}
          kind={filterSubjectSource}
          loading={filterDirectory.loading}
          title={`筛选${field.label}`}
          placeholder={field.label}
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(next) => commit({ [field.key]: next || undefined })}
        />
      );
    }
    if (field.kind === 'bool') {
      return (
        <div className="msg-filter-group">
          <span className="msg-filter-label">{field.label}</span>
          <OptionButtons<string>
            allowClear
            ariaLabel={field.label}
            value={value === undefined ? '' : String(value)}
            options={[
              { value: 'true', label: '是' },
              { value: 'false', label: '否' },
            ]}
            onChange={(next) => commit({ [field.key]: next })}
            onClear={() => commit({ [field.key]: undefined })}
          />
        </div>
      );
    }
    return (
      <Input
        {...common}
        inputMode={field.kind === 'u64' ? 'numeric' : 'text'}
        value={value === undefined ? '' : String(value)}
        onChange={(event) => setDraft((prev) => ({ ...prev, [field.key]: event.target.value }))}
        onClear={() => commit({ [field.key]: undefined })}
        onPressEnter={() => applyFilters(draft, keyword)}
      />
    );
  };

  /** 表单控件 */
  const renderFormControl = (field: FieldConfig) => {
    if (field.readOnly && field.kind !== 'bool') {
      return <Input readOnly placeholder="由外部注册同步维护" maxLength={field.maxLength} />;
    }
    switch (field.kind) {
      case 'textarea':
        return (
          <Input.TextArea
            rows={field.rows ?? 4}
            maxLength={field.maxLength}
            showCount={field.maxLength !== undefined}
            autoSize={{ minRows: field.rows ?? 4, maxRows: 16 }}
            spellCheck={false}
            placeholder={`请输入${field.label}`}
          />
        );
      case 'template':
      case 'jsonTemplate':
        return (
          <TemplateEditor
            rows={field.rows ?? 4}
            maxLength={field.maxLength}
            showCount={field.maxLength !== undefined}
            isJsonTemplate={field.kind === 'jsonTemplate'}
            placeholder={
              field.kind === 'template'
                ? '示例：{{var}} 或 ${var}'
                : 'JSON 模板，如 {"key": {{var:json}}}'
            }
          />
        );
      case 'json':
        return <JsonEditor rows={field.rows ?? 8} placeholder={`请输入${field.label}`} />;
      case 'channelOptions':
        return <ChannelOptionsEditor channelType={channelTypeValue === undefined ? undefined : String(channelTypeValue)} />;
      case 'select':
        return <Select allowClear options={field.options} placeholder={`请选择${field.label}`} />;
      case 'ms':
        return (
          <DatePicker
            showTime
            style={{ width: '100%' }}
            format="YYYY-MM-DD HH:mm:ss"
            placeholder="选择时间"
          />
        );
      case 'bool':
        return <Switch checkedChildren="是" unCheckedChildren="否" disabled={field.readOnly} />;
      case 'dic': {
        const options = dicOptions(field.dic ?? []);
        if (options.length <= 1) {
          return <span>{options[0]?.label ?? '无'}</span>;
        }
        if (options.length <= 5) {
          // Form.Item 会注入 value / onChange，这里的空值是「默认没选」的初值。
          return (
            <OptionButtons
              ariaLabel={field.label}
              value=""
              options={options}
              onChange={() => undefined}
            />
          );
        }
        return <Select options={options} placeholder={`请选择${field.label}`} />;
      }
      case 'ref': {
        const ref = field.ref ? refOptions[field.ref] : undefined;
        if (field.dependsOn) {
          return <DependentRefPicker field={field} form={form} ref={ref} />;
        }
        return (
          <DirectoryPicker
            bundle={refBundle((ref?.options ?? []) as EntitySelectOption[])}
            loading={ref?.loading}
            title={`选择${field.label}`}
            placeholder={`请选择${field.label}`}
            nameLabel={field.label}
            emptyText="还没有可选记录"
          />
        );
      }
      case 'subject': {
        // 类别声明了目标标识键：标识由事件标签按这些键取，配置里不填
        if (subjectField?.key === field.key && subjectTargetKeys) {
          return (
            <Typography.Text type="secondary">
              目标标识由发布方事件标签中的 {subjectTargetKeys} 决定，无需填写
            </Typography.Text>
          );
        }
        // 类别未选、或类别是 screen 这类动态目标时，仍按文本填写业务标识
        if (!subjectSource) {
          const needCategory = subjectField?.subjectBy !== undefined && !subjectByValue;
          return (
            <Input
              maxLength={field.maxLength}
              autoComplete="off"
              placeholder={needCategory ? '请先选择目标类别' : `请输入${field.label}`}
            />
          );
        }
        // 目录读不到时退回手填，不阻塞消息目标维护
        if (directory.error) {
          return (
            <Input
              maxLength={field.maxLength}
              autoComplete="off"
              placeholder={`${field.label}目录加载失败，请手动填写 ID`}
            />
          );
        }
        // 目录里选：左组织/分组树 + 右表搜索分页，与用户管理页同形态
        return (
          <DirectoryPicker
            bundle={directory.bundle}
            kind={subjectSource}
            loading={directory.loading}
            title={`选择${field.label}`}
            placeholder={field.emptyLabel ?? `请选择${field.label}`}
            emptyText="目录里还没有可选目标"
          />
        );
      }
      default:
        return (
          <Input
            maxLength={field.maxLength ?? (field.kind === 'u64' ? 20 : undefined)}
            showCount={field.maxLength !== undefined}
            inputMode={field.kind === 'u64' ? 'numeric' : 'text'}
            autoComplete="off"
            placeholder={`请输入${field.label}`}
          />
        );
    }
  };

  /** 表单校验规则：必填 + u64 数字校验 + JSON/模板 + 长度上限 */
  const rulesFor = (field: FieldConfig): FormRule[] => {
    const rules: FormRule[] = [];
    if (field.required) {
      rules.push({
        required: true,
        whitespace: isTextLike(field),
        message: `请填写${field.label}`,
      });
    }
    if (field.kind === 'u64') {
      rules.push({
        validator: (_rule, value) => {
          if (value === undefined || value === null || value === '') {
            return Promise.resolve();
          }
          return /^\d+$/.test(String(value))
            ? Promise.resolve()
            : Promise.reject(new Error(`${field.label}必须是非负整数（字符串形态）`));
        },
      });
    }
    if (field.maxLength !== undefined && isTextLike(field)) {
      rules.push({
        max: field.maxLength,
        type: 'string',
        message: `${field.label}不能超过 ${field.maxLength} 个字符`,
      });
    }
    if (field.kind === 'json' || field.kind === 'channelOptions') {
      rules.push({
        validator: (_rule, value) => {
          const error = validateJsonText(value === undefined || value === null ? '' : String(value));
          return error ? Promise.reject(new Error(error)) : Promise.resolve();
        },
      });
    }
    if (field.kind === 'template') {
      rules.push({
        validator: (_rule, value) => {
          const error = validateTemplate(value === undefined || value === null ? '' : String(value));
          return error ? Promise.reject(new Error(error)) : Promise.resolve();
        },
      });
    }
    if (field.kind === 'jsonTemplate') {
      rules.push({
        validator: (_rule, value) => {
          const error = validateJsonTemplate(
            value === undefined || value === null ? '' : String(value),
          );
          return error ? Promise.reject(new Error(error)) : Promise.resolve();
        },
      });
    }
    return rules;
  };

  const emptyText = error ? (
    <span>加载失败，请重试</span>
  ) : (
    <Empty description={`暂无${config.name}`}>
      {config.readOnly ? null : (
        <Button type="primary" onClick={openAdd}>
          新增{config.name}
        </Button>
      )}
    </Empty>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, height: '100%', minHeight: 0 }}>
      {sourceField && (
        <SourceTabs sources={eventSources} value={activeSourceId} onChange={changeSource} />
      )}
      <Card variant="borderless">
        {/*
          条件与「查询 / 重置 / 新增」同一行：条件区可伸缩占满左侧，按钮组靠右。
          「刷新」不在这里重复——它和「查询」打的是同一个接口、同一份条件。
        */}
        <div className="msg-toolbar">
          <div className="msg-toolbar-filters">
            <Input
              allowClear
              className="msg-filter-keyword"
              prefix={<Search size={14} /> as unknown as string}
              placeholder="关键字（模糊搜索）"
              value={keyword}
              onChange={(event) => {
                const next = event.target.value;
                setKeyword(next);
                if (keywordTimer.current !== null) window.clearTimeout(keywordTimer.current);
                keywordTimer.current = window.setTimeout(() => applyFilters(draft, next), 350);
              }}
              onClear={() => {
                setKeyword('');
                applyFilters(draft, '');
              }}
              onPressEnter={() => applyFilters(draft, keyword)}
            />
            {searchFields.map((field) => (
              <span key={field.key} className="msg-filter-item">
                {renderFilter(field)}
              </span>
            ))}
          </div>
          <div className="msg-toolbar-foot">
            <Button icon={<RotateCcw size={14} />} onClick={resetFilters}>
              重置
            </Button>
            {config.readOnly ? null : (
              <Button type="primary" icon={<Plus size={14} />} onClick={openAdd}>
                新增{config.name}
              </Button>
            )}
          </div>
        </div>
      </Card>

      {error && (
        <Alert
          type="error"
          showIcon
          message="加载失败"
          description={error.detail || error.message}
          action={
            <Button size="small" onClick={reload}>
              重试
            </Button>
          }
        />
      )}

      <Card
        variant="borderless"
        title={sectionTitle}
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        styles={{ body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', paddingTop: 12 } }}
      >
        <SpecTable<MsgRow>
          pageKey={`msg-${config.key}`}
          sorts={sorts}
          onSortsChange={(next) => {
            setSorts(next);
            applyFilters(draft, keyword, activeSourceId, next);
          }}
          onReload={reload}
          rowKey="id"
          loading={loading}
          columns={columns}
          columnFilters={columnFilters}
          onColumnFiltersChange={(next) => {
            setColumnFilters(next);
            applyFilters(draft, keyword, activeSourceId, sorts, next);
          }}
          dataSource={data.list}
          // 主从页的上表：单选 + 整行可点；操作列里的按钮不触发选中
          rowSelection={
            selectable
              ? {
                  type: 'radio',
                  selectedRowKeys: selectable.selectedId ? [selectable.selectedId] : [],
                  onChange: (_keys, rows) => {
                    if (rows[0]) {
                      selectable.onSelect(rows[0]);
                    }
                  },
                }
              : undefined
          }
          onRow={
            selectable
              ? (record) => ({
                  style: { cursor: 'pointer' },
                  onClick: (event: ReactMouseEvent<HTMLElement>) => {
                    if ((event.target as HTMLElement).closest('.msg-table-actions')) {
                      return;
                    }
                    selectable.onSelect(record);
                  },
                })
              : undefined
          }
          minWidth={scrollX}
          pagination={{
            current: pageNum,
            pageSize,
            total: Number(data.total),
            showSizeChanger: true,
            showQuickJumper: true,
            showTotal: (total) => `共 ${total} 条`,
            onChange: (page, size) => {
              if (size !== pageSize) {
                setPageSize(size);
                return;
              }
              setPageNum(page);
            },
          }}
          locale={{ emptyText }}
        />
      </Card>

      <Modal
        open={formOpen}
        title={editing ? `编辑${config.name}` : `新增${config.name}`}
        width={config.modalWidth ?? 720}
        className="msg-form-modal"
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        maskClosable={!saving}
        closable={!saving}
        onOk={handleSubmit}
        onCancel={() => setFormOpen(false)}
        afterClose={() => {
          form.resetFields();
          setEditing(null);
        }}
      >
        <Form
          form={form}
          className="msg-form"
          onValuesChange={(changed) => {
            // 目标类别变了，旧的目标标识不再适用，清空让用户重新选
            if (subjectField?.subjectBy && Object.prototype.hasOwnProperty.call(changed, subjectField.subjectBy)) {
              form.setFieldValue(subjectField.key, '');
            }
            // 来源变化后，原分类可能不属于新来源；清空避免误提交跨来源关联。
            // 初始化/编辑回填走 setFieldsValue，不会触发这里。
            for (const field of formFields) {
              if (field.dependsOn && Object.prototype.hasOwnProperty.call(changed, field.dependsOn)) {
                form.setFieldValue(field.key, undefined);
              }
            }
          }}
        >
          <AntRow gutter={[16, 12]}>
            {normalFields.map((field) => (
              <Col span={isWideField(field) ? 24 : 12} key={field.key}>
                <FormField
                  name={field.key}
                  label={field.label}
                  rules={rulesFor(field)}
                  valuePropName={field.kind === 'bool' ? 'checked' : undefined}
                  // JSON/模板在输入过程中不校验，避免刚敲一个 `{` 就整片标红；失焦和保存时仍会校验
                  validateTrigger={
                    field.kind === 'json' ||
                    field.kind === 'channelOptions' ||
                    field.kind === 'jsonTemplate' ||
                    field.kind === 'template'
                      ? ['onBlur']
                      : undefined
                  }
                >
                  <FieldTip tip={field.tip}>{renderFormControl(field)}</FieldTip>
                </FormField>
              </Col>
            ))}
          </AntRow>
          {templateFields.length > 0 && (
            <Card
              title="模板"
              style={{ marginTop: 8 }}
              extra={
                <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 'normal' }}>
                  三个模板共用一套编辑器；清空后保存会把该字段置为 NULL
                </Typography.Text>
              }
            >
              <Tabs
                size="small"
                activeKey={activeTemplateTab || templateFields[0]?.key}
                onChange={setActiveTemplateTab}
                items={templateFields.map((field) => ({
                  key: field.key,
                  label: field.label,
                  // 非激活页也挂载：否则那里的 Form.Item 不注册，保存时会漏掉它的校验规则
                  forceRender: true,
                  children: (
                    <TemplateTabPane field={field} rules={rulesFor(field)}>
                      {renderFormControl(field)}
                    </TemplateTabPane>
                  ),
                }))}
              />
            </Card>
          )}
          {editing && (
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12, display: 'block', marginTop: 8 }}
            >
              留空的可选字段不会提交，服务端会把它们当作「不修改」；要删除已保存的模板，请用模板区域的「清空（置 NULL）」按钮。
            </Typography.Text>
          )}
        </Form>
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title={`删除这条${config.name}？`}
        onCancel={() => setDeleteTarget(null)}
        onOk={confirmDelete}
        okText="确认删除"
        cancelText="取消"
        confirmLoading={deleting}
        width={520}
        maskClosable={!deleting}
      >
        <div className="space-y-3">
          <Hint tone="danger">删除后不可恢复；如果还有其他记录在引用它，删除会被阻止，请先处理这些记录。</Hint>
          <AuditPasswordField value={auditPassword} onChange={setAuditPassword} error={auditError || undefined} disabled={deleting} />
        </div>
      </Modal>

      <Drawer
        open={detail !== null}
        title={detail ? `${config.name}详情` : ''}
        width={760}
        rootClassName="msg-detail-drawer"
        onClose={() => setDetail(null)}
      >
        {detail && (
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="ID">
              <Typography.Text className="msg-mono msg-break" copyable>
                {detail.id}
              </Typography.Text>
            </Descriptions.Item>
            {config.fields
              .filter((field) => !fixedKeys.includes(field.key))
              .map((field) => (
                <Descriptions.Item key={field.key} label={field.label}>
                  {renderDetailValue(field, detail, refOptions)}
                </Descriptions.Item>
              ))}
            <Descriptions.Item label="创建时间">
              <span className="msg-mono">{formatMs(detail.createMs as string)}</span>
            </Descriptions.Item>
            <Descriptions.Item label="更新时间">
              <span className="msg-mono">{formatMs(detail.updateMs as string)}</span>
            </Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>
    </div>
  );
}
