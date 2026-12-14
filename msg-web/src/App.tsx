import { createElement, useMemo } from "react";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import { Puzzle } from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { RequireAuth, RequirePerm } from "@/auth/RequireAuth";
import { AppShell } from "@/components/layout/AppShell";
import { useScopedAppMenus } from "@/components/layout/use-shell-apps";
import { Badge, Button, EmptyState, PageHeader, Panel, Spinner } from "@/components/ui/primitives";
import { LoginPage } from "@/pages/LoginPage";
import { ProfilePage } from "@/pages/ProfilePage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { appConfig } from "@/app.config";
import { LEGACY_COMPONENT_ALIASES, PAGE_PERMS, resolveComponent } from "@/pages/registry";
import { ENTITIES } from "@/entities";
import { isCrossShell } from "@/lib/shell";
import type { AdmMenuVo } from "@/lib/types";

function UnregisteredPage({ menu }: { menu: AdmMenuVo }) {
  return (
    <div>
      <PageHeader
        title={menu.name}
        subtitle="这个页面暂时还打不开。"
        actions={<Badge tone="warn">未登记页面</Badge>}
      />
      <Panel title="页面暂不可用" description="请让管理员核对菜单 component，或升级前端。">
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-warn-soft text-warn">
            <Puzzle size={22} />
          </div>
          <p className="max-w-md text-[12.5px] leading-relaxed text-muted">
            该入口不会出现在侧栏，其余菜单与功能不受影响。
          </p>
          <Link
            to="/"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3.5 text-[13px] font-medium text-ink hover:bg-sunken"
          >
            回到消息中心
          </Link>
        </div>
      </Panel>
    </div>
  );
}

function NoMenuPage() {
  return (
    <EmptyState
      title="没有可见菜单"
      description="当前账号还没有 msg 的菜单，请让管理员在 adm 的「角色 → 授权」里分配。"
    />
  );
}

function AuthzPendingPage() {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <Spinner />
      <p className="text-[12.5px] text-muted">正在加载账号菜单与权限…</p>
    </div>
  );
}

function AuthzErrorPage({ message, onRetry }: { message?: string | null; onRetry: () => void }) {
  return (
    <EmptyState
      title="账号权限加载失败"
      description={message ? `无法读取账号权限信息：${message}。` : "页面与菜单暂时不可用。"}
      action={<Button variant="secondary" onClick={onRetry}>重新加载</Button>}
    />
  );
}

function LoginRoute() {
  const { session } = useAuth();
  return session ? <Navigate to="/" replace /> : <LoginPage />;
}

function renderMenu(menu: AdmMenuVo) {
  const component = resolveComponent(menu.component);
  if (!component) return <UnregisteredPage menu={menu} />;
  const page = createElement(component);
  const componentKey = menu.component
    ? (LEGACY_COMPONENT_ALIASES[menu.component] ?? menu.component)
    : undefined;
  const perm = componentKey ? PAGE_PERMS[componentKey] : undefined;
  return perm ? <RequirePerm perm={perm}>{page}</RequirePerm> : page;
}

export function AppRoutes() {
  const { authz, authzError, authzLoading, refreshAuthz } = useAuth();
  const {
    menus: scopedMenus,
    pending: appsPending,
    error: appsError,
    retry: retryApps,
  } = useScopedAppMenus(authz?.menus, authz?.ephemeral === true);

  const menuRoutes = useMemo(() => {
    const seen = new Set<string>();
    const routes: Array<{ path: string; menu: AdmMenuVo }> = [];
    const sorted = [...(scopedMenus)].sort(
      (a, b) => a.treeCode.localeCompare(b.treeCode) || a.id.localeCompare(b.id),
    );
    for (const menu of sorted) {
      if (!menu.component || menu.linkType !== 1 || menu.enabled === false) continue;
      if (isCrossShell(menu)) continue;
      const path = menu.path.startsWith("/") ? menu.path.slice(1) : menu.path;
      if (!path || seen.has(path)) continue;
      seen.add(path);
      routes.push({ path, menu });
    }
    return routes;
  }, [scopedMenus]);

  /** 所有实体路径都保留直达入口；后端已下发同 path 时以菜单标题/权限为准。 */
  const staticRoutes = useMemo(() => {
    const seen = new Set(menuRoutes.map((item) => item.path));
    return ENTITIES.map((entity) => ({ path: entity.key, component: entity.key })).filter(
      (item) => !seen.has(item.path),
    );
  }, [menuRoutes]);

  const rootMenu = useMemo(
    () =>
      (scopedMenus).find(
        (menu) =>
          menu.path === "/" &&
          menu.linkType === 1 &&
          menu.enabled !== false &&
          !isCrossShell(menu),
      ) ?? null,
    [scopedMenus],
  );

  const defaultPath =
    menuRoutes
      .filter(({ menu }) => Boolean(resolveComponent(menu.component)))
      .map(({ menu }) => menu.path)
      .find((path) => path && path !== "/") ?? null;
  const pendingFallback = (authzLoading && !authz) || appsPending;
  const errorFallback = (Boolean(authzError) && !authz) || Boolean(appsError);
  const scopeErrorMessage = appsError instanceof Error ? appsError.message : undefined;
  const retryScope = () => {
    if (appsError) retryApps();
    else refreshAuthz();
  };
  const fallback = pendingFallback ? (
    <AuthzPendingPage />
  ) : errorFallback ? (
    <AuthzErrorPage message={scopeErrorMessage ?? authzError} onRetry={retryScope} />
  ) : (
    <NotFoundPage />
  );

  const indexElement = pendingFallback ? (
    <AuthzPendingPage />
  ) : errorFallback ? (
    <AuthzErrorPage message={scopeErrorMessage ?? authzError} onRetry={retryScope} />
  ) : rootMenu && appConfig.renderRootMenu ? (
    renderMenu(rootMenu)
  ) : defaultPath ? (
    <Navigate to={appConfig.homePath ?? defaultPath} replace />
  ) : (
    <NoMenuPage />
  );

  // 目录未就绪/失败时，静态业务路由和权限门也不能抢先渲染。
  const scopeGate = appsPending ? (
    <AuthzPendingPage />
  ) : appsError ? (
    <AuthzErrorPage message={scopeErrorMessage ?? authzError} onRetry={retryScope} />
  ) : null;
  if (scopeGate) return scopeGate;

  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route element={<RequireAuth><AppShell /></RequireAuth>}>
        <Route index element={indexElement} />
        <Route path="profile" element={<ProfilePage />} />
        {menuRoutes.map(({ path, menu }) => (
          <Route key={menu.id} path={path} element={renderMenu(menu)} />
        ))}
        {staticRoutes.map(({ path, component }) => {
          const Page = resolveComponent(component)!;
          return (
            <Route
              key={path}
              path={path}
              element={
                <RequirePerm perm={PAGE_PERMS[component]}>
                  <Page />
                </RequirePerm>
              }
            />
          );
        })}
        {/* 旧消息分类地址与 event-category component 别名继续可用。 */}
        <Route path="event-category" element={<Navigate to="/message-category" replace />} />
        <Route path="*" element={fallback} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

export default function App() {
  return <AppRoutes />;
}
