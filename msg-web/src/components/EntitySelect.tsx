import { Select } from "@/components/ui/primitives";

export interface EntitySelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  detail?: string;
}

export default function EntitySelect({
  value,
  onChange,
  options,
  placeholder,
  disabled,
  allowClear,
  className,
}: {
  value?: string;
  onChange?: (value: string | undefined) => void;
  options: EntitySelectOption[];
  placeholder?: string;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
}) {
  return (
    <Select
      className={className}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onChange?.(event.target.value || undefined)}
      aria-label={placeholder}
    >
      {allowClear !== false && <option value="">{placeholder ?? "全部"}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </Select>
  );
}
