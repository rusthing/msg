import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { useForm, type FormInstance, type FormRule } from "./form";

function captureForm(): FormInstance {
  let captured: FormInstance | undefined;
  function Capture() {
    const [form] = useForm();
    captured = form;
    return null;
  }
  renderToStaticMarkup(createElement(Capture));
  return captured!;
}

const required: FormRule[] = [{ required: true, message: "条件值不能为空" }];

describe("轻量表单注册生命周期", () => {
  it("每次渲染更新同一字段规则，旧 cleanup 在卸载时仍能删除当前注册", async () => {
    const form = captureForm();
    const firstPath = ["conditions", 0, "value"];
    const nextPath = ["conditions", 0, "value"];
    form.setFieldValue(firstPath, "");

    const cleanup = form.register(firstPath, required);
    // 模拟无依赖 effect 重渲染：path 是新数组，rules 也可能已更新。
    form.register(nextPath, [{ required: true, message: "新的校验文案" }]);
    await expect(form.validateFields()).rejects.toMatchObject({
      errorFields: [{ name: firstPath, errors: ["新的校验文案"] }],
    });

    cleanup();
    await expect(form.validateFields()).resolves.toBeTruthy();
    expect(form.getFieldError(firstPath)).toBeUndefined();
  });

  it("字段被删除后不会继续校验旧行", async () => {
    const form = captureForm();
    const path = ["conditions", 0, "value"];
    form.setFieldValue("conditions", []);
    const cleanup = form.register(path, required);
    cleanup();

    await expect(form.validateFields()).resolves.toBeTruthy();
  });
});
