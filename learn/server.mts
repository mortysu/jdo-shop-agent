import { createConfig } from "./src/config.mts";
import { createSources, startServer } from "./src/http/app.mts";

/** 本地只读后台入口：只绑定 127.0.0.1，不写库、不发送设备动作。 */
async function main(): Promise<void> {
  const config = createConfig();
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
  console.log(`站点学习后台（只读）已启动：${app.url}/`);
  console.log(`真实数据：${app.url}/?view=matrix&source=sqlite`);
  console.log(`演示数据：${app.url}/?view=matrix&source=demo`);
  console.log("只监听本机 127.0.0.1；仅支持 GET/HEAD；按 Ctrl+C 停止。");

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
