/**
 * 联邦入口：给 uiam 桌面用的页面级模块。
 *
 * 与独立访问的区别只在「外壳」：这里用 MemoryRouter 把路由关在窗口内部，不碰宿主
 * 地址栏；页面清单、数据接口和鉴权仍复用 App.tsx 的同一份实现。主题通过 props
 * 传入（React 单例后 props 就是最可靠的通道），标题由当前路由推导后回报给宿主。
 */
import { useEffect, useRef } from 'react';
import { App as AntdApp, ConfigProvider } from 'antd';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ENTITIES } from '../entities';
import { antdConfig, ThemeModeContext } from '../lib/theme-config';
import { FederatedOverlayRoot } from '../lib/federated-overlay';
import '../styles/global.css';
import './federation.css';

export interface MsgFederatedProps {
  theme?: 'light' | 'dark';
  initialPath?: string;
  onRoute?: (path: string, title: string) => void;
  /**
   * 宿主拿到的窗口内导航入口。交了就只换页面（保住窗口内的展开状态和草稿），
   * 不交则宿主退回「改 key 重挂」的老办法。
   */
  navRef?: { current: { go: (path: string) => void } | null };
}

/** 路由 → 标题：实体页用实体的 title，首页用固定标题 */
function titleOf(pathname: string): string {
  const slug = pathname.replace(/^\/+/, '');
  if (!slug) return '消息中心';
  const hit = ENTITIES.find((entity) => entity.key === slug);
  return hit ? hit.title : '消息中心';
}

function RouteReporter({ onRoute }: { onRoute?: MsgFederatedProps['onRoute'] }) {
  const { pathname } = useLocation();
  useEffect(() => {
    onRoute?.(pathname, titleOf(pathname));
  }, [pathname, onRoute]);
  return null;
}

/**
 * 把窗口内的 navigate 交给宿主。
 *
 * uiam 标题栏的前进 / 后退优先走这里：只换当前页，窗口里的展开状态、表单草稿都留着。
 * 宿主拿不到这个入口（旧版远端模块，或组件还没挂上）时才退回「改 key 重挂远端组件」。
 * 用 replace 是因为历史由宿主统一记，子应用再 push 一条只会长出一份对不上的栈。
 */
function NavBridge({ navRef }: { navRef?: MsgFederatedProps["navRef"] }) {
  const navigate = useNavigate();
  useEffect(() => {
    if (!navRef) return;
    navRef.current = { go: (path: string) => navigate(path, { replace: true }) };
    return () => {
      navRef.current = null;
    };
  }, [navRef, navigate]);
  return null;
}

export default function MsgFederatedApp({
  theme = 'light',
  initialPath = '/',
  onRoute,
  navRef,
}: MsgFederatedProps) {
  const entry = initialPath.startsWith('/') ? initialPath : '/';
  const config = antdConfig({ dark: theme === 'dark' });
  // Modal / Drawer 挂到这个节点上：遮罩只盖本窗口，而不是整个 uiam 桌面
  const rootRef = useRef<HTMLDivElement>(null);
  return (
    <FederatedOverlayRoot resolve={() => rootRef.current}>
      <div ref={rootRef} className="msg-federated" data-theme={theme}>
        <ThemeModeContext.Provider value={theme === 'dark'}>
          <ConfigProvider {...config}>
            <AntdApp>
              <MemoryRouter initialEntries={[entry]}>
                <RouteReporter onRoute={onRoute} />
                <NavBridge navRef={navRef} />
                <AppRoutes />
              </MemoryRouter>
            </AntdApp>
          </ConfigProvider>
        </ThemeModeContext.Provider>
      </div>
    </FederatedOverlayRoot>
  );
}
