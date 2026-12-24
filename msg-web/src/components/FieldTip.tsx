import { cloneElement, isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';

/**
 * 控件 + 控件下方的说明文字。
 *
 * kit 的 `Form.Item` 把 `hint` 合并进 `extra`，而 `Field` 的 `extra` 画在标签同一行的右侧；
 * 长提示（渠道配置这种一两百字的说明）会把标签挤成竖排。这里让 `Form.Item` 克隆的直接子元素
 * 承接 `value` / `onChange` / `onBlur` 等受控属性并透给真正的控件，提示另起一行画在控件下面。
 */
export function FieldTip({
  tip,
  children,
  ...controlProps
}: {
  tip?: ReactNode;
  children: ReactNode;
  [key: string]: unknown;
}) {
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, controlProps)
    : children;
  return (
    <>
      {control}
      {tip ? <p className="mt-1 text-[11.5px] leading-4 text-muted">{tip}</p> : null}
    </>
  );
}