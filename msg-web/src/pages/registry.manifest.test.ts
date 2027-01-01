import { describe, expect, it } from "vitest";
import { PAGE_COMPONENTS, PAGE_PERMS, PAGE_PERM_EXCEPTIONS } from "./registry";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ENTITIES } from "@/entities";
import { titleOfPath } from "@/federation/title";

interface Manifest {
  app: string;
  components: string[];
}

describe("msg 页面注册表", () => {
  it("ENTITIES 的每个 key 都有组件、权限和配置映射", () => {
    for (const entity of ENTITIES) {
      expect(PAGE_COMPONENTS[entity.key], entity.key).toBeTruthy();
      expect(PAGE_PERMS[entity.key], entity.key).toMatch(/^GET:\/msg\//);
    }
    // 非实体的独立页面：工作台（overview）、消息详情、投递明细、队列
    const nonEntity = ["overview", "message-detail", "delivery-detail", "queue"];
    for (const key of nonEntity) {
      expect(PAGE_COMPONENTS[key], key).toBeTruthy();
    }
    expect(Object.keys(PAGE_COMPONENTS)).toHaveLength(ENTITIES.length + nonEntity.length);
  });

  it("隐藏分级体系和旧分类别名链接仍有标题/组件", () => {
    expect(PAGE_COMPONENTS["event-level-group"]).toBeTruthy();
    expect(titleOfPath("/event-level-group")).toBe("事件分级体系");
    expect(titleOfPath("/event-category")).toBe("消息分类");
    expect(titleOfPath("/")).toBe("工作台");
    expect(titleOfPath("/delivery-detail")).toBe("投递明细");
    expect(titleOfPath("/queue")).toBe("队列");
    expect(titleOfPath("/message/4252713883056910336")).toBe("消息详情");
  });
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../../data/page-components.json", import.meta.url)), "utf8"),
  ) as Manifest;

  it("manifest 属于 msg 且与 PAGE_COMPONENTS 完全一致", () => {
    expect(manifest.app).toBe("msg");
    expect([...manifest.components].sort()).toEqual(Object.keys(PAGE_COMPONENTS).sort());
    expect(new Set(manifest.components).size).toBe(manifest.components.length);
  });

  it("每个页面都有真实查询 URN 或结构化权限例外", () => {
    for (const component of Object.keys(PAGE_COMPONENTS)) {
      expect(
        PAGE_PERMS[component] || PAGE_PERM_EXCEPTIONS[component],
        `${component} 缺少页面权限说明`,
      ).toBeTruthy();
    }
  });
});
