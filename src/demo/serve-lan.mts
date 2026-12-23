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
  const file = path === "/" ? "index.html" : path.replace(/^\/+/, "");
  const p = join(DEMO_DIR, file);
  if (existsSync(p)) {
    res.writeHead(200, { "content-type": MIME[extname(p)] || "application/octet-stream" });
    res.end(readFileSync(p));
  } else {
    res.writeHead(404).end("not found");
  }
}).listen(PORT, "0.0.0.0", () => {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((x): x is { address: string; family: string; internal: boolean } => !!x && !x.internal && x.family === "IPv4")
    .map((x) => x.address);
  console.log(`局域网静态服务已启动:0.0.0.0:${PORT}`);
  console.log(`设备浏览器访问:http://<下列任一IP>:${PORT}/index.html`);
  ips.forEach((ip) => console.log(`  http://${ip}:${PORT}/index.html`));
});
