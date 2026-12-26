import { createElement, type ComponentType } from "react";
import Dashboard from "@/pages/Dashboard";
import EntityPage from "@/pages/EntityPage";
import EventLevelPage from "@/pages/EventLevelPage";
import MessageTargetPage from "@/pages/MessageTargetPage";
import { ENTITIES } from "@/entities";

function entityComponent(key: string): ComponentType {
  const config = ENTITIES.find((item) => item.key === key);
  if (!config) throw new Error(`未找到 msg 实体配置：${key}`);
  const Page = () => createElement(EntityPage, { key, config });
  Page.displayName = `EntityPage(${key})`;
  return Page;
}

const eventSourcePage = entityComponent("event-source");
const eventGroupPage = entityComponent("event-group");
const messageCategoryPage = entityComponent("message-category");
const eventLevelGroupPage = entityComponent("event-level-group");
const targetCategoryPage = entityComponent("target-category");
const channelPage = entityComponent("channel");
const messagePage = entityComponent("message");
const messageTargetChannelPage = entityComponent("message-target-channel");
const targetCategoryChannelPage = entityComponent("target-category-channel");
const deliveryPage = entityComponent("delivery");
const deliveryTargetPage = entityComponent("delivery-target");
const deliveryChannelPage = entityComponent("delivery-channel");
const deliveryChannelLogPage = entityComponent("delivery-channel-log");
const deadLetterPage = entityComponent("dead-letter");
const messageQueuePage = entityComponent("message-queue");
const deliveryQueuePage = entityComponent("delivery-queue");

/** 菜单 component → 页面组件唯一登记处（含隐藏的 event-level-group）。 */
export const PAGE_COMPONENTS: Record<string, ComponentType> = {
  overview: Dashboard,
  "event-source": eventSourcePage,
  "event-group": eventGroupPage,
  "message-category": messageCategoryPage,
  "event-level-group": eventLevelGroupPage,
  "event-level": EventLevelPage,
  "target-category": targetCategoryPage,
  channel: channelPage,
  message: messagePage,
  "message-target": MessageTargetPage,
  "message-target-channel": messageTargetChannelPage,
  "target-category-channel": targetCategoryChannelPage,
  delivery: deliveryPage,
  "delivery-target": deliveryTargetPage,
  "delivery-channel": deliveryChannelPage,
  "delivery-channel-log": deliveryChannelLogPage,
  "dead-letter": deadLetterPage,
  "message-queue": messageQueuePage,
  "delivery-queue": deliveryQueuePage,
};

/** 页面查询 URN 使用真实 /page（delivery 使用实际 search/page）。 */
export const PAGE_PERMS: Record<string, string> = {
  "event-source": "GET:/msg/event-source/page",
  "event-group": "GET:/msg/event-group/page",
  "message-category": "GET:/msg/message-category/page",
  "event-level-group": "GET:/msg/event-level-group/page",
  "event-level": "GET:/msg/event-level/page",
  "target-category": "GET:/msg/target-category/page",
  channel: "GET:/msg/channel/page",
  message: "GET:/msg/message/page",
  "message-target": "GET:/msg/message-target/page",
  "message-target-channel": "GET:/msg/message-target-channel/page",
  "target-category-channel": "GET:/msg/target-category-channel/page",
  delivery: "GET:/msg/delivery/search/page",
  "delivery-target": "GET:/msg/delivery-target/page",
  "delivery-channel": "GET:/msg/delivery-channel/page",
  "delivery-channel-log": "GET:/msg/delivery-channel-log/page",
  "dead-letter": "GET:/msg/dead-letter/page",
  "message-queue": "GET:/msg/message-queue/page",
  "delivery-queue": "GET:/msg/delivery-queue/page",
};

/** 聚合总览没有独立统计接口；实际读取多张真实表的 count/page。 */
export const PAGE_PERM_EXCEPTIONS: Record<string, string> = {
  overview: "聚合页无独立 overview URN，分别校验 event-source/message-category/channel/message/delivery/dead-letter/message-queue/delivery-queue 的真实查询 URN；新增统计卡片时复核",
};

/** 旧菜单 component 名保留映射；不新增第二套页面实现。 */
export const LEGACY_COMPONENT_ALIASES: Record<string, string> = {
  "event-category": "message-category",
};

export function resolveComponent(component?: string): ComponentType | undefined {
  if (!component) return undefined;
  return PAGE_COMPONENTS[component] ?? PAGE_COMPONENTS[LEGACY_COMPONENT_ALIASES[component]];
}

export function isRegisteredComponent(component?: string): boolean {
  return Boolean(resolveComponent(component));
}
