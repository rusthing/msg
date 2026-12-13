import type { AdmMenuVo } from "@/lib/types";
import { ENTITIES } from "@/entities";

const STATIC_TITLES: Record<string, string> = {
  "/": "消息中心",
  "/login": "登录",
  "/profile": "个人资料",
};

function normalizePath(path: string): string {
  if (!path.startsWith("/")) return "";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function pathMatches(menuPath: string, pathname: string): boolean {
  return menuPath === "/"
    ? pathname === "/"
    : pathname === menuPath || pathname.startsWith(`${menuPath}/`);
}

/** 优先使用 authz 菜单真实名称；隐藏实体和旧链接使用本地元数据兜底。 */
export function titleOfPath(pathname: string, menus: AdmMenuVo[] = []): string {
  const normalized = normalizePath(pathname) || "/";
  if (STATIC_TITLES[normalized]) return STATIC_TITLES[normalized];

  let matched: AdmMenuVo | null = null;
  let matchedPath = "";
  for (const menu of menus) {
    if (menu.linkType !== 1 || menu.enabled === false) continue;
    const path = normalizePath(menu.path ?? "");
    if (!path || path === "/") continue;
    if (!pathMatches(path, normalized)) continue;
    if (path.length > matchedPath.length) {
      matched = menu;
      matchedPath = path;
    }
  }
  if (matched) return matched.name;

  const slug = normalized.split("/").filter(Boolean).pop() ?? "";
  if (slug === "event-category") return "事件分类";
  return ENTITIES.find((item) => item.key === slug)?.title ?? "消息中心";
}
