import { createConfig } from "./src/config.mts";
import { join } from "node:path";
import { createSources, startServer } from "./src/http/app.mts";

/** 本机入口仅向独立归属库写入人工判定，采集库只读，不发送设备动作。 */
async function main(): Promise<void> {
  const config = createConfig();
  config.reviewPath = join(config.projectRoot, "db", "learn.sqlite");
  let sources;
  try {
    sources = createSources(config);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`启动失败：${message}`);
    process.exitCode = 1;
    return;
  }
  const app = await startServer({ config, ...sources });
  console.log(`站点学习后台已启动：${app.url}/`);
  console.log(`真实数据：${app.url}/?view=matrix&source=sqlite`);
  console.log(`演示数据：${app.url}/?view=matrix&source=demo`);
  console.log("仅本机访问，采集库只读，人工归属独立保存到 db/learn.sqlite。按 Ctrl+C 停止。");

  const shutdown = (): void => {
    void app.close().then(() => {
      console.log("已停止。");
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`启动失败：${message}`);
  process.exitCode = 1;
});
