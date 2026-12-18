/** 局域网静态服务:把 demo/ 车机壳与目标站页面服务到 0.0.0.0:8788,平板/车机浏览器直接访问。
 *  用途:真机(小米平板/8255 台架)不开 PC 演示引擎时,单独把壳页面部署到设备浏览器;
 *  另提供 /api/u1/notifications 端点 —— 回放 demo_out/u1_shared_data.json(引擎上次脱敏后的真实数据),
 *  设备侧 carplay.html 自行拉取该端点,与 PC 演示同一数据链路形态(存本地→局域网共享→CarPlay 自取)。
 *  端口与 npm run demo 一致(8788),二者勿同时启动;真机 URL:http://<PC局域网IP>:8788/index.html
 *  启动:node src/demo/serve-lan.mts */
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { networkInterfaces } from "node:os";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DEMO_DIR = join(ROOT, "demo");
const OUT_DIR = join(ROOT, "demo_out");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".json": "application/json", ".png": "image/png",
  ".js": "text/javascript", ".css": "text/css", ".ico": "image/x-icon"
};
const PORT = 8788;

createServer((req, res) => {
  const path = (req.url || "/").split("?")[0];
  /* U1 共享数据端点:脱敏后数据回放(缺文件时 404,carplay.html 自行显示拉取失败) */
  if (path === "/api/u1/notifications") {
    const f = join(OUT_DIR, "u1_shared_data.json");
    if (existsSync(f)) {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" });
      res.end(readFileSync(f));
    } else {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8" }).end("{}");
    }
    return;
  }
  /* 静态文件:index.html 为壳,其余按路径取 demo/ 内文件 */
  const file = path === "/" ? "index.html" : path.replace(/^\/+/, "");
  const p = join(DEMO_DIR, file);
  if (existsSync(p)) {
    res.writeHead(200, { "content-type": MIME[extname(p)] || "application/octet-stream" });
    res.end(readFileSync(p));
  } else {
    res.writeHead(404).end("not found");
  }
}).listen(PORT, "0.0.0.0", () => {
  /* 打印本机局域网地址,便于在设备浏览器输入 */
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((x): x is { address: string; family: string; internal: boolean } => !!x && !x.internal && x.family === "IPv4")
    .map((x) => x.address);
  console.log(`局域网静态服务已启动:0.0.0.0:${PORT}`);
  console.log(`设备浏览器访问:http://<下列任一IP>:${PORT}/index.html`);
  ips.forEach((ip) => console.log(`  http://${ip}:${PORT}/index.html`));
});
