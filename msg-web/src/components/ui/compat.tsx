/**
 * 旧 msg 页面调用形状到 kit 基础组件的薄适配层。
 * 仅用于保留元数据页的业务结构；不引入第二套样式或组件依赖。
 */
import {
  useEffect,
  useId,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Badge,
  Button as KitButton,
  EmptyState,
  Hint,
  Input as KitInput,
  Select as KitSelect,
  Switch as KitSwitch,
  Textarea,
} from "./primitives";
import { Drawer as KitDrawer, Modal as KitModal } from "./overlay";
import { copyText } from "@/lib/utils";

export { Button } from "../Button";

export function AutoComplete({
  disabled,
  value,
  onChange,
  options = [],
  placeholder,
  style,
}: {
  value?: string;
  onChange?: (value: string) => void;
  options?: Array<{ value: string; label: string }>;
  placeholder?: string;
  style?: CSSProperties;
  disabled?: boolean;
  filterOption?: boolean | ((input: string, option?: { value?: string }) => boolean);
}) {
  const listId = `msg-autocomplete-${useId().replace(/:/g, "")}`;
  return (
    <>
      <KitInput
        list={listId}
        value={value ?? ""}
        disabled={disabled}
        placeholder={placeholder}
        style={style}
        onChange={(event) => onChange?.(event.target.value)}
      />
      <datalist id={listId}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </datalist>
    </>
  );
}

export const Input = Object.assign(
  function Input({
    allowClear: _allowClear,
    prefix,
    onClear,
    onPressEnter,
    showCount: _showCount,
    className,
    value,
    onChange,
    ...props
  }: React.InputHTMLAttributes<HTMLInputElement> & {
    allowClear?: boolean;
    showCount?: boolean;
    prefix?: ReactNode;
    onClear?: () => void;
    onPressEnter?: () => void;
  }) {
    return (
      <span className={`relative block ${className ?? ""}`}>
        {prefix && <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted">{prefix}</span>}
        <KitInput
          {...props}
          value={value ?? ""}
          onChange={onChange}
          onKeyDown={(event) => {
            props.onKeyDown?.(event);
            if (event.key === "Enter" && !event.nativeEvent.isComposing) onPressEnter?.();
          }}
          className={`${prefix ? "pl-8" : ""} ${allowClearWithValue(value, _allowClear) ? "pr-8" : ""}`}
        />
        {allowClearWithValue(value, _allowClear) ? (
          <button
            type="button"
            aria-label="清空"
            className="absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center text-muted"
            onClick={() => {
              onClear?.();
            }}
          >
            ×
          </button>
        ) : null}
      </span>
    );
  },
  {
    TextArea: function TextArea({
      autoSize: _autoSize,
      showCount: _showCount,
      maxLength,
      rows,
      className,
      value,
      ...props
    }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & {
      autoSize?: unknown;
      showCount?: boolean;
    }) {
      return (
        <span className="block">
          <Textarea {...props} rows={rows} maxLength={maxLength} value={value ?? ""} className={className} />
          {_showCount && maxLength !== undefined ? (
            <span className="mt-0.5 block text-right text-[10.5px] text-muted">{String(value ?? "").length}/{maxLength}</span>
          ) : null}
        </span>
      );
    },
    Password: function Password(props: React.InputHTMLAttributes<HTMLInputElement>) {
      return <KitInput {...props} type="password" />;
    },
  },
);

function allowClearWithValue(value: unknown, allowClear?: boolean) {
  return Boolean(allowClear && value !== undefined && value !== null && String(value).length > 0);
}

export function Select({
  options = [],
  value,
  onChange,
  allowClear,
  mode,
  className,
  style,
  placeholder,
  disabled,
  loading: _loading,
  showSearch: _showSearch,
  optionFilterProp: _optionFilterProp,
  popupMatchSelectWidth: _popupMatchSelectWidth,
  ...props
}: Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value"> & {
  options?: Array<{ value: string | number; label: string; disabled?: boolean }>;
  value?: string | number | string[];
  onChange?: (value: any, option?: any) => void;
  allowClear?: boolean;
  mode?: "multiple" | "tags";
  loading?: boolean;
  showSearch?: boolean;
  optionFilterProp?: string;
  popupMatchSelectWidth?: boolean;
  placeholder?: string;
}) {
  if (mode === "multiple") {
    const values = Array.isArray(value) ? value.map(String) : [];
    const toggle = (next: string) => {
      const set = new Set(values);
      if (set.has(next)) set.delete(next);
      else set.add(next);
      onChange?.([...set]);
    };
    return (
      <div className={`flex max-h-32 flex-wrap gap-1 overflow-y-auto rounded-lg border border-line-strong p-2 ${className ?? ""}`} style={style}>
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            disabled={option.disabled || disabled}
            onClick={() => toggle(String(option.value))}
            className={`rounded-md border px-2 py-1 text-[12px] ${values.includes(String(option.value)) ? "border-accent bg-accent-soft text-accent-strong" : "border-line text-ink-soft"}`}
          >
            {option.label}
          </button>
        ))}
      </div>
    );
  }
  return (
    <KitSelect
      {...props}
      disabled={disabled}
      className={className}
      style={style}
      value={value === undefined || value === null ? "" : String(value)}
      onChange={(event) => {
        const raw = event.target.value;
        const option = options.find((item) => String(item.value) === raw);
        const original = option?.value ?? raw;
        onChange?.(raw === "" ? undefined : original, option);
      }}
    >
      <option value="">{placeholder ?? (allowClear === false ? "请选择" : "全部")}</option>
      {options.map((option) => (
        <option key={String(option.value)} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </KitSelect>
  );
}

export const Switch = Object.assign(
  function Switch({
    checked,
    onChange,
    checkedChildren,
    unCheckedChildren,
    disabled,
    loading: _loading,
    value,
  }: {
    checked?: boolean;
    value?: boolean;
    onChange?: (checked: boolean) => void;
    checkedChildren?: ReactNode;
    unCheckedChildren?: ReactNode;
    disabled?: boolean;
    loading?: boolean;
    size?: string;
  }) {
    return (
      <KitSwitch
        checked={Boolean(checked ?? value)}
        onChange={(next) => onChange?.(next)}
        disabled={disabled}
        onText={typeof checkedChildren === "string" ? checkedChildren : undefined}
        offText={typeof unCheckedChildren === "string" ? unCheckedChildren : undefined}
        size="sm"
        label="状态"
      />
    );
  },
  {},
);

export function DatePicker({
  disabled,
  style: _style,
  value,
  onChange,
  placeholder,
}: {
  value?: string | null;
  onChange?: (value: string | null) => void;
  showTime?: boolean;
  format?: string;
  style?: CSSProperties;
  [key: string]: unknown;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <KitInput
      type="datetime-local"
      step={1}
      value={value ?? ""}
      disabled={disabled}
      aria-label={placeholder ?? "选择时间"}
      onChange={(event) => onChange?.(event.target.value || null)}
    />
  );
}

export function Tag({ color: _color, children }: { color?: string; children: ReactNode }) {
  const tone = _color === "success" || _color === "green" ? "success" : _color === "warning" || _color === "orange" ? "warn" : _color === "error" || _color === "red" ? "danger" : _color === "blue" || _color === "geekblue" ? "info" : "neutral";
  return <Badge tone={tone}>{children}</Badge>;
}

export function Tooltip({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return <span title={typeof title === "string" || typeof title === "number" ? String(title) : undefined}>{children}</span>;
}

export const Typography = {
  Text: function Text({
    type,
    strong,
    code,
    copyable,
    className,
    style,
    children,
  }: {
    type?: "secondary" | "danger" | "warning";
    strong?: boolean;
    code?: boolean;
    copyable?: boolean | { text?: string };
    className?: string;
    style?: CSSProperties;
    children: ReactNode;
    ellipsis?: unknown;
  }) {
    const tone = type === "danger" ? "text-danger" : type === "warning" ? "text-warn" : type === "secondary" ? "text-muted" : "text-ink";
    return (
      <span
        className={`${tone} ${strong ? "font-medium" : ""} ${code ? "msg-mono rounded bg-sunken px-1" : ""} ${className ?? ""}`}
        style={style}
      >
        {children}
        {copyable ? (
          <button
            type="button"
            aria-label="复制"
            className="ml-1 text-muted hover:text-ink"
            onClick={() => void copyText(typeof copyable === "object" && copyable.text ? copyable.text : String(children))}
          >
            复制
          </button>
        ) : null}
      </span>
    );
  },
};

export function Space({
  direction = "horizontal",
  size = 8,
  wrap,
  align,
  className,
  style,
  children,
}: {
  direction?: "horizontal" | "vertical";
  size?: number | number[];
  wrap?: boolean;
  align?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const gap = Array.isArray(size) ? size[1] ?? 8 : size;
  return (
    <div
      className={`flex ${direction === "vertical" ? "flex-col" : "flex-row"} ${wrap ? "flex-wrap" : ""} ${className ?? ""}`}
      style={{ gap, alignItems: align === "start" ? "flex-start" : align === "center" ? "center" : undefined, ...style }}
    >
      {children}
    </div>
  );
}

export function Row({ gutter: _gutter, children, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { gutter?: unknown }) {
  return <div {...props} className={`flex flex-wrap gap-x-4 ${className ?? ""}`}>{children}</div>;
}

export function Col({ xs: _xs, xl: _xl, sm, span, children, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { xs?: number; xl?: number; sm?: number; span?: number }) {
  const width = span === 24 || sm === 24 ? "100%" : "calc(50% - 8px)";
  return <div {...props} className={className} style={{ ...props.style, width, minWidth: 0 }}>{children}</div>;
}

export function Card({
  title,
  extra,
  children,
  className,
  style,
  styles,
  variant: _variant,
  loading,
}: {
  title?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  styles?: { body?: CSSProperties };
  variant?: string;
  loading?: boolean;
}) {
  return (
    <section
      className={`rounded-[14px] border border-line bg-surface shadow-panel ${className ?? ""}`}
      style={style}
    >
      {(title || extra) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="text-[13.5px] font-semibold text-ink">{title}</div>
          {extra}
        </header>
      )}
      <div className="p-4" style={styles?.body}>{loading ? <div className="py-10 text-center text-muted">正在加载…</div> : children}</div>
    </section>
  );
}

export function Alert({ type = "info", message, description, action, title, showIcon: _showIcon }: {
  type?: "info" | "success" | "warning" | "error";
  message?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  showIcon?: boolean;
}) {
  return (
    <Hint tone={type === "error" ? "danger" : type === "warning" ? "warn" : "neutral"}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-medium">{message ?? title}</div>
          {description && <div className="mt-1">{description}</div>}
        </div>
        {action}
      </div>
    </Hint>
  );
}

export function Empty({ description, children }: { image?: unknown; description?: ReactNode; children?: ReactNode }) {
  return <EmptyState title={String(description ?? "暂无数据")} action={children} />;
}

export function Descriptions({ children, column: _column, bordered: _bordered, size: _size }: {
  children: ReactNode;
  column?: number;
  bordered?: boolean;
  size?: string;
}) {
  return <dl className="divide-y divide-line rounded-lg border border-line">{children}</dl>;
}
Descriptions.Item = function DescriptionItem({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-3 px-3 py-2 text-[12.5px]">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-ink-soft">{children}</dd>
    </div>
  );
};

export function Tabs({ items, activeKey, onChange, size: _size }: {
  items: Array<{ key: string; label: ReactNode; children: ReactNode; forceRender?: boolean }>;
  activeKey?: string;
  onChange?: (key: string) => void;
  size?: string;
}) {
  const active = activeKey ?? items[0]?.key;
  return (
    <div>
      <div role="tablist" className="mb-3 flex gap-1 border-b border-line">
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={active === item.key}
            onClick={() => onChange?.(item.key)}
            className={`px-3 py-2 text-[12.5px] ${active === item.key ? "border-b-2 border-accent font-medium text-accent-strong" : "text-muted"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <div key={item.key} hidden={active !== item.key}>
          {item.children}
        </div>
      ))}
    </div>
  );
}

export const Modal = function Modal({
  open,
  title,
  onCancel,
  onOk,
  okText = "确定",
  cancelText = "取消",
  confirmLoading,
  width,
  children,
  maskClosable = true,
  closable: _closable = true,
  destroyOnHidden: _destroy,
  afterClose,
  className: _className,
}: {
  open: boolean;
  title: ReactNode;
  onCancel?: () => void;
  onOk?: () => void | Promise<void>;
  okText?: string;
  cancelText?: string;
  confirmLoading?: boolean;
  width?: number;
  children: ReactNode;
  maskClosable?: boolean;
  closable?: boolean;
  destroyOnHidden?: boolean;
  afterClose?: () => void;
  className?: string;
}) {
  useEffect(() => {
    if (!open) afterClose?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const wide = width && width >= 800 ? "max-w-[860px]" : width && width >= 700 ? "max-w-[760px]" : "max-w-[640px]";
  return (
    <KitModal
      open={open}
      title={title}
      onClose={() => onCancel?.()}
      dismissable={maskClosable && !confirmLoading}
      width={`w-[94vw] ${wide}`}
      footer={
        <>
          <KitButton size="sm" onClick={() => onCancel?.()} disabled={confirmLoading}>{cancelText}</KitButton>
          <KitButton size="sm" variant="primary" loading={confirmLoading} onClick={() => void onOk?.()}>{okText}</KitButton>
        </>
      }
    >
      {children}
    </KitModal>
  );
};

export const Drawer = function Drawer({ open, title, onClose, width = 560, children }: {
  open: boolean;
  title: ReactNode;
  onClose?: () => void;
  width?: number;
  rootClassName?: string;
  children: ReactNode;
}) {
  const widthClass = width >= 700 ? "max-w-[760px]" : width >= 600 ? "max-w-[680px]" : "max-w-[520px]";
  return (
    <KitDrawer open={open} title={title} onClose={() => onClose?.()} width={`w-full ${widthClass}`}>
      {children}
    </KitDrawer>
  );
};

export const Grid = {
  useBreakpoint: () => {
    const [lg, setLg] = useState(true);
    useEffect(() => {
      const query = window.matchMedia("(min-width: 1024px)");
      const update = () => setLg(query.matches);
      update();
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }, []);
    return useMemo(() => ({ lg }), [lg]);
  },
};
