/**
 * 星巴克商城 · Chrome Bridge 真浏览器链路(用户真实会话档案,不做任何绕过)
 * 前置:浏览器装好 Midscene 扩展,侧面板 Bridge Mode 指向 ws://localhost:3766
 * 运行:node src/demo/starbucks-bridge.mts(浏览器会弹「允许」,请点 Allow / Always Allow)
 * 链路:connectNewTab → 首页断言 → 标题读取 → 检索输入/提交 → 结果断言(04-09 策略)
 */
import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AgentOverChromeBridge } from "@midscene/web/bridge-mode";

loadEnv({ path: fileURLToPath(new URL("../../.env", import.meta.url)) });
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
mkdirSync(join(ROOT, "demo_out", "starbucks"), { recursive: true });

const agent = new AgentOverChromeBridge();
try {
  console.log("桥接启动:等待扩展握手(浏览器弹「允许」请点 Allow)……");
  await agent.connectNewTabWithUrl("https://store.dsc.starbucks.co.jp/");
  console.log("[00] 已连接真实浏览器标签页");

  /* 04 定位/07 结果就绪:与 android 冒烟同口径的首页断言 */
  await agent.aiAssert(
    "The Starbucks Japan online store homepage has loaded, and a search box or a search icon is visible on the screen. The page is NOT a captcha or human verification page."
  );
  console.log("[01] 首页可达断言:PASS(真实浏览器会话)");

  const title = await agent.aiQuery<string>("the page title text");
  console.log("[02] 页面标题:", title);

  /* 05-06 触点与焦点:定位输入框→输入→提交(模仿用户点击) */
  await agent.aiInput("マグボトル", "the store search input box");
  console.log("[03] 检索词已输入:マグボトル");
  await agent.aiTap("the search submit button");
  console.log("[04] 已点击搜索按钮");

  /* 07-09 结果识别:结果列表与商品相关性断言 */
  await agent.aiAssert(
    "A search result list is visible and the products are related to mugs or tumblers (マグボトル)."
  );
  console.log("[05] 检索结果断言:PASS — 真实站购物链路(检索→结果)打通");
} catch (e) {
  console.log("链路失败:", (e as Error).message.split("\n")[0].slice(0, 400));
} finally {
  await agent.destroy();
}
