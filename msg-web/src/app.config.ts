import type { AppConfig, Authz } from "@/lib/app-config";
import { BUILTIN_MENUS, BUILTIN_PERM_URNS } from "@/components/layout/builtin-menus";

/** msg 应用外壳差异；实体字段、请求与专用编辑器留在本仓。 */
export const appConfig: AppConfig = {
  code: "msg",
  scopeClass: "msg-federated",
  brandName: "消息中心",
  brandSubtitle: "事件 · 模板 · 多渠道投递",
  footerName: "MSG",
  footerDescription: "事件来源 · 消息定义 · 投递链路",
  commandBrand: "msg-web",
  shellPrefsKey: "msg.shell.collapsed",
  renderRootMenu: true,
  homePath: null,
  authzFallback: (userId: string): Authz | null => {
    if (!import.meta.env.DEV) return null;
    return {
      userId,
      roles: [],
      perms: [],
      menus: BUILTIN_MENUS,
      permUrns: BUILTIN_PERM_URNS,
      scopes: [],
      loadedAt: String(Date.now()),
      ephemeral: true,
    };
  },
  authzNotice: (authz: Authz): string | null =>
    authz.ephemeral
      ? "adm 暂不可用，当前以开发内置菜单运行；联调动态菜单与页面授权请启动 adm-svr。"
      : null,
  headerAccessory: null,
  fullBleed: null,
};
