import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import type { LearnConfig } from "../config.mts";
import { buildRunDetail } from "../domain/evidence.mts";
import { buildMatrix, buildSiteDetail } from "../domain/status.mts";
import type { LearningSource, MatrixFilters } from "../domain/types.mts";
import { DemoSource } from "../sources/demo-source.mts";
import { SqliteSource } from "../sources/sqlite-source.mts";
import { resolveImageFile } from "./image-guard.mts";

export interface SourceBundle {
  sqlite: SqliteSource;
  demo: DemoSource;
}

export interface RequestHandlerOptions extends SourceBundle {
  config: LearnConfig;
  quiet?: boolean;
}

export interface RunningApp {
  server: Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** 创建 SQLite 只读数据源与隔离演示数据源。 */
export function createSources(config: LearnConfig): SourceBundle {
  return {
    sqlite: new SqliteSource(config),
    demo: new DemoSource(),
  };
}

/** 按请求的 source 参数选择数据源；默认 sqlite，未知值拒绝。 */
function selectSource(url: URL, sources: SourceBundle): { source: LearningSource | null; error: string | null } {
  const raw = url.searchParams.get("source");
  if (raw === null || raw === "" || raw === "sqlite") return { source: sources.sqlite, error: null };
  if (raw === "demo") return { source: sources.demo, error: null };
  return { source: null, error: "未知数据源：仅支持 sqlite 或 demo" };
}

/** 写入统一安全响应头。 */
function applySecurityHeaders(res: ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

/** 发送 JSON；HEAD 请求只发送头部。 */
function sendJson(res: ServerResponse, status: number, body: unknown, headOnly: boolean): void {
  const text = JSON.stringify(body);
  const buffer = Buffer.from(text, "utf8");
  applySecurityHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", buffer.length);
  res.setHeader("Cache-Control", "no-store");
  res.end(headOnly ? undefined : buffer);
}

/** 发送纯文本错误。 */
function sendText(res: ServerResponse, status: number, text: string, headOnly: boolean): void {
  const buffer = Buffer.from(text, "utf8");
  applySecurityHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Length", buffer.length);
  res.setHeader("Cache-Control", "no-store");
  res.end(headOnly ? undefined : buffer);
}

/** 安全解码 URL 路径片段；非法百分号编码返回 null。 */
function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** 根据扩展名返回静态资源 MIME。 */
function contentTypeFor(file: string): string {
  const ext = extname(file).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "text/javascript; charset=utf-8";
  if (ext === ".map") return "application/json; charset=utf-8";
  return "application/octet-stream";
}

/** 判断候选静态文件是否位于允许目录内。 */
function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !rel.includes(`..${sep}`);
}

/** 发送静态文件；只允许 web 根目录与 public/assets 下的白名单文件。 */
function serveStatic(config: LearnConfig, pathname: string, res: ServerResponse, headOnly: boolean): void {
  if (pathname === "/favicon.ico") {
    res.statusCode = 204;
    res.end();
    return;
  }
  let filePath: string | null = null;
  if (pathname === "/" || pathname === "/index.html") {
    filePath = join(config.webRoot, "index.html");
  } else if (pathname === "/styles.css") {
    filePath = join(config.webRoot, "styles.css");
  } else if (pathname.startsWith("/assets/")) {
    const relativePath = pathname.slice("/assets/".length);
    if (!/^[A-Za-z0-9._/-]+$/.test(relativePath) || relativePath.includes("..")) {
      sendText(res, 400, "Bad Request", headOnly);
      return;
    }
    const assetsRoot = resolve(config.publicRoot, "assets");
    const candidate = resolve(assetsRoot, relativePath);
    if (!isInside(assetsRoot, candidate)) {
      sendText(res, 400, "Bad Request", headOnly);
      return;
    }
    filePath = candidate;
  }
  if (!filePath || !existsSync(filePath)) {
    sendText(res, 404, "Not Found", headOnly);
    return;
  }
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      sendText(res, 404, "Not Found", headOnly);
      return;
    }
    const body = readFileSync(filePath);
    applySecurityHeaders(res);
    res.statusCode = 200;
    res.setHeader("Content-Type", contentTypeFor(filePath));
    res.setHeader("Content-Length", body.length);
    res.setHeader("Cache-Control", "no-cache");
    res.end(headOnly ? undefined : body);
  } catch {
    sendText(res, 500, "Internal Server Error", headOnly);
  }
}

/** 处理 /api/* 请求；所有接口只读，只支持 GET/HEAD。 */
function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  options: RequestHandlerOptions,
  headOnly: boolean,
): void {
  const { config, quiet } = options;
  void req;
  void quiet;
  const pathname = url.pathname;

  if (pathname === "/api/health") {
    const selected = selectSource(url, options);
    if (!selected.source) {
      sendJson(res, 400, { error: { code: "bad_source", message: selected.error } }, headOnly);
      return;
    }
    sendJson(
      res,
      200,
      {
        ok: true,
        readOnly: true,
        source: selected.source.kind,
        demo: selected.source.isDemo,
        time: new Date().toISOString(),
      },
      headOnly,
    );
    return;
  }

  if (pathname.startsWith("/api/images/")) {
    const token = decodeSegment(pathname.slice("/api/images/".length));
    if (!token) {
      sendText(res, 400, "Bad Request", headOnly);
      return;
    }
    const image = resolveImageFile(config, token);
    if (!image) {
      sendText(res, 404, "Not Found", headOnly);
      return;
    }
    try {
      const body = readFileSync(image.path);
      applySecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader("Content-Type", image.mime);
      res.setHeader("Content-Length", body.length);
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("Content-Disposition", "inline");
      res.end(headOnly ? undefined : body);
    } catch {
      sendText(res, 404, "Not Found", headOnly);
    }
    return;
  }

  const selected = selectSource(url, options);
  if (!selected.source) {
    sendJson(res, 400, { error: { code: "bad_source", message: selected.error } }, headOnly);
    return;
  }
  const source = selected.source;

  if (pathname === "/api/matrix") {
    const filters: MatrixFilters = {
      site: url.searchParams.get("site") ?? undefined,
      category: url.searchParams.get("category") ?? undefined,
      methodType: url.searchParams.get("methodType") ?? undefined,
      pageStatus: url.searchParams.get("pageStatus") ?? undefined,
      since: url.searchParams.get("since") ?? undefined,
      device: url.searchParams.get("device") ?? undefined,
      layout: url.searchParams.get("layout") ?? undefined,
    };
    const data = buildMatrix(source, config, filters);
    sendJson(res, 200, { source: source.kind, demo: source.isDemo, ...data, warnings: source.getWarnings() }, headOnly);
    return;
  }

  if (pathname.startsWith("/api/sites/")) {
    const site = decodeSegment(pathname.slice("/api/sites/".length));
    if (!site) {
      sendJson(res, 400, { error: { code: "bad_request", message: "站点参数编码非法" } }, headOnly);
      return;
    }
    const detail = buildSiteDetail(source, config, site);
    if (!detail) {
      sendJson(res, 404, { error: { code: "site_not_found", message: `未找到站点：${site}` } }, headOnly);
      return;
    }
    sendJson(res, 200, { source: source.kind, demo: source.isDemo, ...detail, warnings: source.getWarnings() }, headOnly);
    return;
  }

  if (pathname.startsWith("/api/runs/")) {
    const runKey = decodeSegment(pathname.slice("/api/runs/".length));
    if (!runKey) {
      sendJson(res, 400, { error: { code: "bad_request", message: "运行参数编码非法" } }, headOnly);
      return;
    }
    const run = source.getRun(runKey);
    if (!run) {
      sendJson(res, 404, { error: { code: "run_not_found", message: `未找到运行：${runKey}` } }, headOnly);
      return;
    }
    const detail = buildRunDetail(source, run, config);
    sendJson(
      res,
      200,
      { source: source.kind, demo: source.isDemo, generatedAt: new Date().toISOString(), run: detail },
      headOnly,
    );
    return;
  }

  sendJson(res, 404, { error: { code: "not_found", message: "接口不存在" } }, headOnly);
}

/** 创建 HTTP 请求处理器；只允许 GET/HEAD，其他方法统一 405。 */
export function createRequestHandler(options: RequestHandlerOptions): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const started = Date.now();
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.on("finish", () => {
      if (!options.quiet) {
        console.log(`${method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
      }
    });
    try {
      if (method !== "GET" && method !== "HEAD") {
        applySecurityHeaders(res);
        res.setHeader("Allow", "GET, HEAD");
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "后台只读，只支持 GET/HEAD" } }, false);
        return;
      }
      const headOnly = method === "HEAD";
      if (url.pathname.startsWith("/api/")) {
        handleApi(req, res, url, options, headOnly);
        return;
      }
      serveStatic(options.config, url.pathname, res, headOnly);
    } catch (error) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      console.error(`[learn] 请求处理失败 ${method} ${url.pathname}: ${message}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: { code: "internal_error", message: "服务内部错误" } }, false);
      } else {
        res.end();
      }
    }
  };
}

/** 启动只读 HTTP 服务；测试可传 port=0 使用系统分配端口。 */
export function startServer(
  options: RequestHandlerOptions & { port?: number },
): Promise<RunningApp> {
  const handler = createRequestHandler(options);
  const server = createServer(handler);
  const port = options.port ?? options.config.port;
  const host = options.config.host;
  return new Promise((resolveStart, rejectStart) => {
    server.once("error", (error) => {
      rejectStart(error);
    });
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      const displayHost = host === "::1" ? "[::1]" : host;
      resolveStart({
        server,
        port: actualPort,
        url: `http://${displayHost}:${actualPort}`,
        close: () =>
          new Promise<void>((resolveClose) => {
            server.close(() => {
              options.sqlite.close();
              options.demo.close();
              resolveClose();
            });
          }),
      });
    });
  });
}
