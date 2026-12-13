/**
 * msg 元数据表单的轻量受控内核。
 *
 * 只实现本仓使用的 Form.Item / useWatch / Form.List / validateFields 语义，
 * 控件全部是原生或 kit 组件。字段三态（未修改 / 清空 / null）仍由调用方的
 * touched 集合决定，避免迁移时改变后端 ModifyDto 的提交契约。
 */
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type NamePath = string | number | Array<string | number>;
export type FormValues = Record<string, unknown>;

export interface FormRule {
  required?: boolean;
  whitespace?: boolean;
  message?: string;
  max?: number;
  min?: number;
  type?: "string" | "array";
  validator?: (rule: unknown, value: unknown) => Promise<void>;
}

interface Registration {
  path: NamePath;
  rules: FormRule[];
}

function pathKey(path: NamePath): string {
  return JSON.stringify(Array.isArray(path) ? path : [path]);
}

function segments(path: NamePath): Array<string | number> {
  return Array.isArray(path) ? path : [path];
}

function getAt(root: unknown, path: NamePath): unknown {
  let current = root;
  for (const segment of segments(path)) {
    if (current === undefined || current === null) return undefined;
    current = (current as Record<string | number, unknown>)[segment];
  }
  return current;
}

function setAt(root: FormValues, path: NamePath, value: unknown): FormValues {
  const parts = segments(path);
  if (parts.length === 0) return root;
  const nextRoot: FormValues | unknown[] = Array.isArray(root) ? [...root] : { ...root };
  let cursor: Record<string | number, unknown> = nextRoot as Record<string | number, unknown>;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    const existing = cursor[part];
    const child = existing && typeof existing === "object" ? existing : {};
    const copied = Array.isArray(child) ? [...child] : { ...child };
    cursor[part] = copied;
    cursor = copied as Record<string | number, unknown>;
  }
  cursor[parts[parts.length - 1]] = value;
  return nextRoot as FormValues;
}

export interface FormInstance<T extends FormValues = FormValues> {
  values: T;
  version: number;
  subscribe: (listener: () => void) => () => void;
  getFieldValue: (path: NamePath) => unknown;
  getFieldsValue: () => T;
  setFieldValue: (path: NamePath, value: unknown) => void;
  setFieldsValue: (values: FormValues) => void;
  setFields: (fields: Array<{ name: NamePath; value?: unknown; touched?: boolean; errors?: string[] }>) => void;
  resetFields: () => void;
  isFieldTouched: (path: NamePath) => boolean;
  getFieldError: (path: NamePath) => string | undefined;
  validateFields: () => Promise<T>;
  register: (path: NamePath, rules: FormRule[]) => () => void;
  validateField: (path: NamePath) => Promise<string | null>;
}

export function useForm<T extends FormValues = FormValues>(initial?: Partial<T>): [FormInstance<T>] {
  const ref = useRef<FormInstance<T> | null>(null);
  if (!ref.current) {
    const valuesRef = { current: { ...(initial ?? {}) } as T };
    const touched = new Set<string>();
    const errors = new Map<string, string[]>();
    const registrations = new Map<string, Registration>();
    const listeners = new Set<() => void>();
    let version = 0;
    const emit = () => {
      version += 1;
      for (const listener of listeners) listener();
    };
    const instance: FormInstance<T> = {
      get values() {
        return valuesRef.current;
      },
      get version() {
        return version;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getFieldValue(path) {
        return getAt(valuesRef.current, path);
      },
      getFieldsValue() {
        return valuesRef.current;
      },
      setFieldValue(path, value) {
        valuesRef.current = setAt(valuesRef.current, path, value) as T;
        emit();
      },
      setFieldsValue(values) {
        let next = valuesRef.current;
        for (const [key, value] of Object.entries(values)) next = setAt(next, key, value) as T;
        valuesRef.current = next;
        emit();
      },
      setFields(fields) {
        for (const field of fields) {
          const key = pathKey(field.name);
          if (Object.prototype.hasOwnProperty.call(field, "value")) {
            valuesRef.current = setAt(valuesRef.current, field.name, field.value) as T;
          }
          if (field.touched) touched.add(key);
          if (field.errors?.length) errors.set(key, field.errors);
          else errors.delete(key);
        }
        emit();
      },
      resetFields() {
        valuesRef.current = {} as T;
        touched.clear();
        errors.clear();
        emit();
      },
      isFieldTouched(path) {
        return touched.has(pathKey(path));
      },
      getFieldError(path) {
        return errors.get(pathKey(path))?.[0];
      },
      async validateField(path) {
        const key = pathKey(path);
        const registration = registrations.get(key);
        if (!registration) return null;
        const value = getAt(valuesRef.current, path);
        const rules = registration.rules;
        for (const rule of rules) {
          const empty =
            value === undefined ||
            value === null ||
            (typeof value === "string" && (rule.whitespace ? !value.trim() : value === "")) ||
            (Array.isArray(value) && value.length === 0);
          if (rule.required && empty) return rule.message ?? "请填写该字段";
          if (!empty && rule.type === "array" && rule.max !== undefined && Array.isArray(value) && value.length < rule.max) {
            return rule.message ?? "选项数量不足";
          }
          if (!empty && rule.max !== undefined && rule.type !== "array" && typeof value === "string" && value.length > rule.max) {
            return rule.message ?? `不能超过 ${rule.max} 个字符`;
          }
          if (rule.validator) {
            try {
              await rule.validator(rule, value);
            } catch (reason) {
              return reason instanceof Error ? reason.message : String(reason);
            }
          }
        }
        errors.delete(key);
        return null;
      },
      async validateFields() {
        const failed: Array<{ name: Array<string | number>; errors: string[] }> = [];
        for (const registration of registrations.values()) {
          const error = await instance.validateField(registration.path);
          const key = pathKey(registration.path);
          if (error) {
            errors.set(key, [error]);
            failed.push({ name: segments(registration.path) as Array<string | number>, errors: [error] });
          } else {
            errors.delete(key);
          }
        }
        emit();
        if (failed.length) throw { errorFields: failed };
        return valuesRef.current;
      },
      register(path, rules) {
        const key = pathKey(path);
        // 同一 key 的字段每次渲染都会更新 rules；复用注册项，使首次 effect
        // 返回的 cleanup 在卸载时仍能识别并删除它。数组 path 每次渲染都是
        // 新引用，不能用 `entry.path === path` 判断注册归属。
        const entry = registrations.get(key) ?? { path, rules };
        entry.path = path;
        entry.rules = rules;
        registrations.set(key, entry);
        return () => {
          if (registrations.get(key) !== entry) return;
          registrations.delete(key);
          errors.delete(key);
        };
      },
    };
    ref.current = instance;
  }
  return [ref.current];
}

interface FormContextValue {
  form: FormInstance;
  onValuesChange?: (changed: FormValues, values: FormValues) => void;
}

const FormContext = createContext<FormContextValue | null>(null);
const FormListContext = createContext<NamePath>([]);

export function joinNamePath(prefix: NamePath, name: NamePath): Array<string | number> {
  return [...segments(prefix), ...segments(name)];
}

export function useFormContext(): FormContextValue {
  const context = useContext(FormContext);
  if (!context) throw new Error("Form 控件必须位于 Form 内");
  return context;
}

export function Form({
  form,
  children,
  onValuesChange,
  className,
  ...props
}: {
  form: FormInstance;
  children: ReactNode;
  onValuesChange?: (changed: FormValues, values: FormValues) => void;
  className?: string;
} & Omit<React.FormHTMLAttributes<HTMLFormElement>, "onChange">) {
  const value = useMemo(() => ({ form, onValuesChange }), [form, onValuesChange]);
  return (
    <FormContext.Provider value={value}>
      <form
        {...props}
        className={className}
        onSubmit={(event) => {
          event.preventDefault();
          props.onSubmit?.(event);
        }}
      >
        {children}
      </form>
    </FormContext.Provider>
  );
}

Form.useForm = useForm;
Form.useFormInstance = function useFormInstance(): FormInstance {
  return useFormContext().form;
};
Form.useWatch = function useWatch(path: NamePath, form?: FormInstance): unknown {
  const context = useContext(FormContext);
  const instance = form ?? context?.form;
  if (!instance) throw new Error("useWatch 缺少 form 上下文");
  useSyncExternalStore(instance.subscribe, () => instance.version, () => instance.version);
  return instance.getFieldValue(path);
};

export function FormItem({
  name,
  label,
  rules = [],
  valuePropName = "value",
  extra,
  hint,
  noStyle = false,
  required: _required,
  validateTrigger: _validateTrigger,
  style: _style,
  children,
  className,
}: {
  name?: NamePath;
  label?: ReactNode;
  rules?: FormRule[];
  valuePropName?: string;
  extra?: ReactNode;
  hint?: ReactNode;
  noStyle?: boolean;
  required?: boolean;
  validateTrigger?: string[];
  colon?: boolean;
  style?: React.CSSProperties;
  className?: string;
  children: ReactNode;
}) {
  const { form, onValuesChange } = useFormContext();
  const listPath = useContext(FormListContext);
  const path = name === undefined ? [] : joinNamePath(listPath, name);
  const key = pathKey(path);
  useSyncExternalStore(form.subscribe, () => form.version, () => form.version);
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  // 动态 validator/required 依赖当前表单状态；每次渲染刷新注册项，避免旧闭包。
  useEffect(() => {
    if (name) form.register(path, rules);
  });
  useEffect(() => {
    if (!name) return;
    return form.register(path, rulesRef.current);
  }, [form, key, Boolean(name)]);

  if (!name) {
    return (
      <div className={className ?? "mb-4 flex flex-col gap-1.5"}>
        {label && <span className="text-[12px] font-medium text-ink-soft">{label}</span>}
        {children}
        {(extra || hint) && <p className="text-[11.5px] leading-relaxed text-muted">{extra ?? hint}</p>}
      </div>
    );
  }
  const value = form.getFieldValue(path);
  const errorText = form.getFieldError(path);

  const setValue = (next: unknown) => {
    form.setFields([{ name: path, value: next, touched: true }]);
    const changed = { [String(Array.isArray(path) ? path[0] : path)]: next };
    onValuesChange?.(changed, form.getFieldsValue());
  };

  const controlChild = Children.toArray(children).find(isValidElement) as
    | React.ReactElement<Record<string, unknown>>
    | undefined;
  const childProps: Record<string, unknown> = {
    [valuePropName]: value ?? (valuePropName === "checked" ? false : ""),
    onChange: (next: unknown) => {
      const actual =
        next && typeof next === "object" && "target" in next
          ? (next as { target: { value?: unknown; checked?: unknown } }).target[
              valuePropName === "checked" ? "checked" : "value"
            ]
          : next;
      setValue(actual);
      const original = controlChild?.props.onChange as ((value: unknown) => void) | undefined;
      original?.(actual);
    },
    onBlur: (event: unknown) => {
      const original = controlChild?.props.onBlur as ((value: unknown) => void) | undefined;
      original?.(event);
      void form.validateField(path).then((message) => {
        form.setFields([{ name: path, touched: true, errors: message ? [message] : [] }]);
      });
    },
  };
  if (valuePropName === "checked") childProps.checked = Boolean(value);
  const cloned = cloneField(children, childProps);

  if (noStyle) return cloned;
  return (
    <div className={className ?? "mb-4 flex flex-col gap-1.5"}>
      {label && (
        <span className="text-[12px] font-medium text-ink-soft">
          {label}
          {(_required || rules.some((rule) => rule.required)) && <span className="ml-0.5 text-danger">*</span>}
        </span>
      )}
      {cloned}
      {(extra || hint) && !errorText && <p className="text-[11.5px] leading-relaxed text-muted">{extra ?? hint}</p>}
      {errorText && <p className="text-[11.5px] text-danger">{errorText}</p>}
    </div>
  );
}

// 保留控件后的条件提示等兄弟节点，只给第一个有效控件注入表单属性。
function cloneField(child: React.ReactNode, props: Record<string, unknown>) {
  let cloned = false;
  return Children.map(child, (node) => {
    if (cloned || !isValidElement(node)) return node;
    cloned = true;
    return cloneElement(node as React.ReactElement<Record<string, unknown>>, props);
  });
}

export function FormList({
  name,
  children,
}: {
  name: NamePath;
  children: (
    fields: Array<{ key: number; name: number }>,
    operations: { add: (value?: unknown) => void; remove: (index: number) => void },
  ) => ReactNode;
}) {
  const { form } = useFormContext();
  const parentPath = useContext(FormListContext);
  const path = joinNamePath(parentPath, name);
  useSyncExternalStore(form.subscribe, () => form.version, () => form.version);
  const values = form.getFieldValue(path);
  const rows = Array.isArray(values) ? values : [];
  const fields = rows.map((_, index) => ({ key: index, name: index }));
  return (
    <FormListContext.Provider value={path}>
      {children(fields, {
        add: (value) => form.setFieldValue(path, [...rows, value ?? {}]),
        remove: (index) => form.setFieldValue(path, rows.filter((_, rowIndex) => rowIndex !== index)),
      })}
    </FormListContext.Provider>
  );
}

Form.Item = FormItem as unknown as typeof FormItem;
Form.List = FormList;
