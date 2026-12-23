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

  await agent.aiAssert(
    "The Starbucks Japan online store homepage has loaded, and a search box or a search icon is visible on the screen. The page is NOT a captcha or human verification page."
  );
  console.log("[01] 首页可达断言:PASS(真实浏览器会话)");

  const title = await agent.aiQuery<string>("the page title text");
  console.log("[02] 页面标题:", title);

  await agent.aiInput("マグボトル", "the store search input box");
  console.log("[03] 检索词已输入:マグボトル");
  await agent.aiTap("the search submit button");
  console.log("[04] 已点击搜索按钮");

  await agent.aiAssert(
    "A search result list is visible and the products are related to mugs or tumblers (マグボトル)."
  );
  console.log("[05] 检索结果断言:PASS — 真实站购物链路(检索→结果)打通");
} catch (e) {
  console.log("链路失败:", (e as Error).message.split("\n")[0].slice(0, 400));
} finally {
  await agent.destroy();
}
