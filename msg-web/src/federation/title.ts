import type { AdmMenuVo } from "@/lib/types";
import { ENTITIES } from "@/entities";

const STATIC_TITLES: Record<string, string> = {
  "/": "工作台",
  "/login": "登录",
  "/profile": "个人资料",
  "/delivery-detail": "投递明细",
  "/queue": "队列",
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
  // 消息详情：/message/<id>，优先于菜单 /message 的前缀匹配
  if (/^\/message\/[^/]+$/.test(normalized)) return "消息详情";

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

  const segments = normalized.split("/").filter(Boolean);
  const slug = segments.pop() ?? "";
  if (slug === "event-category") return "消息分类";
  return ENTITIES.find((item) => item.key === slug)?.title ?? "工作台";
}
