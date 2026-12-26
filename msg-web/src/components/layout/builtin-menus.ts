import type { AdmMenuContract } from "@/lib/adm-contract";

/** 仅开发环境且 adm 不可达时使用；生产严格依赖 /adm/auth/me。 */
const GROUPS: Array<[string, string, string, string]> = [
  ["002", "msg-config", "消息配置", "/event-source"],
  ["003", "delivery-chain", "投递链路", "/delivery"],
  ["004", "queues", "队列", "/message-queue"],
];

const PAGES: Array<[string, string, string, string, string?]> = [
  ["001", "overview", "概览", "/", "gauge"],
  ["002001", "event-source", "事件来源", "/event-source", "list"],
  ["002002", "message-category", "消息分类", "/message-category", "list"],
  ["002009", "event-level", "事件级别", "/event-level", "layers"],
  ["002010", "event-group", "事件分组", "/event-group", "layers"],
  ["002003", "target-category", "目标类别", "/target-category", "list"],
  ["002004", "channel", "投递渠道", "/channel", "list"],
  ["002005", "message", "消息定义", "/message", "list"],
  ["002006", "message-target", "消息目标", "/message-target", "list"],
  ["002007", "message-target-channel", "目标渠道绑定", "/message-target-channel", "list"],
  ["002008", "target-category-channel", "默认渠道集", "/target-category-channel", "list"],
  ["003001", "delivery", "投递记录", "/delivery", "list"],
  ["003002", "delivery-target", "投递目标", "/delivery-target", "list"],
  ["003003", "delivery-channel", "投递渠道任务", "/delivery-channel", "list"],
  ["003004", "delivery-channel-log", "渠道投递日志", "/delivery-channel-log", "list"],
  ["003005", "dead-letter", "死信", "/dead-letter", "list"],
  ["004001", "message-queue", "消息队列", "/message-queue", "list"],
  ["004002", "delivery-queue", "投递队列", "/delivery-queue", "list"],
];

function menu(
  treeCode: string,
  code: string,
  name: string,
  path: string,
  component: string | undefined,
  icon = "list",
): AdmMenuContract {
  return {
    id: `builtin-${code}`,
    appId: "msg",
    treeCode,
    code,
    name,
    path,
    component,
    linkType: 1,
    icon,
    keepAlive: false,
    visible: true,
    enabled: true,
  };
}

export const BUILTIN_MENUS: AdmMenuContract[] = [
  ...PAGES.map(([treeCode, code, name, path, icon]) =>
    menu(treeCode, code, name, path, code, icon),
  ),
  ...GROUPS.map(([treeCode, code, name, path]) => menu(treeCode, code, name, path, undefined, "folder")),
];

/**
 * 开发兜底只用于界面走查：放行与 `PAGE_PERMS` 完全一致的页面查询 URN。
 * 它不是后端授权，也不代表放行写接口；生产不启用。
 */
export const BUILTIN_PERM_URNS = [
  "GET:/msg/event-source/page",
  "GET:/msg/message-category/page",
  "GET:/msg/event-group/page",
  "GET:/msg/event-level-group/page",
  "GET:/msg/event-level/page",
  "GET:/msg/target-category/page",
  "GET:/msg/channel/page",
  "GET:/msg/message/page",
  "GET:/msg/message-target/page",
  "GET:/msg/message-target-channel/page",
  "GET:/msg/target-category-channel/page",
  "GET:/msg/delivery/search/page",
  "GET:/msg/delivery-target/page",
  "GET:/msg/delivery-channel/page",
  "GET:/msg/delivery-channel-log/page",
  "GET:/msg/dead-letter/page",
  "GET:/msg/message-queue/page",
  "GET:/msg/delivery-queue/page",
];
