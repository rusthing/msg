/** 兼容 msg 旧调用的可清空按钮组；视觉与键盘交互复用 kit。 */
import { OptionButtons as KitOptionButtons } from "@/components/ui/OptionButtons";

export interface OptionButtonsOption<T extends string | number = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export default function OptionButtons<T extends string | number = string>({
  options,
  value,
  onChange,
  ariaLabel,
  allowClear = false,
  clearLabel = "全部",
  disabled = false,
  className,
}: {
  options: OptionButtonsOption<T>[];
  value?: T;
  onChange: (value: T | undefined) => void;
  ariaLabel: string;
  allowClear?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  className?: string;
}) {
  const entries = allowClear ? [{ value: "" as T, label: clearLabel }, ...options] : options;
  return (
    <KitOptionButtons
      ariaLabel={ariaLabel}
      options={entries}
      value={(value ?? (allowClear ? ("" as T) : options[0]?.value)) as T}
      disabled={disabled}
      className={className}
      onChange={(next) => onChange(next === "" && allowClear ? undefined : next)}
    />
  );
}
