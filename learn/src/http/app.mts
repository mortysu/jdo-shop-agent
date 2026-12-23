import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import type { LearnConfig } from "../config.mts";
import { buildRunDetail } from "../domain/evidence.mts";
import { buildChainSlice, normalizeChainFilterValue, zeroChainSummary } from "../domain/chain-slice.mts";
import { buildMatrix, buildSiteDetail } from "../domain/status.mts";
import {
  compareChainIds, formatDateTime, isJsonObject, jsonString, METHOD_LABELS, normalizeMethodType, runStatusLabel,
  type LearningSource, type MatrixFilters,
} from "../domain/types.mts";
import { DemoSource } from "../sources/demo-source.mts";
import { SqliteSource } from "../sources/sqlite-source.mts";
import { resolveImageFile } from "./image-guard.mts";
import { AttributionStore } from "../sources/attribution-store.mts";
import { ReviewError } from "../domain/attribution.mts";
import { handleReview, withReviews } from "./attribution.mts";
import { LearningTaskStore } from "../sources/learning-task-store.mts";
import { handleLearningTask } from "./learning-task.mts";
import { handleTrial } from "./trial.mts";
import { handleSkills } from "./skills.mts";

export interface SourceBundle {
  sqlite: SqliteSource;
  demo: DemoSource;
}

export interface RequestHandlerOptions extends SourceBundle {
  reviews?: AttributionStore;
  tasks?: LearningTaskStore;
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

export function createSources(config: LearnConfig): SourceBundle {
  return {
    sqlite: new SqliteSource(config),
    demo: new DemoSource(),
  };
}

function selectSource(url: URL, sources: SourceBundle): { source: LearningSource | null; error: string | null } {
  const raw = url.searchParams.get("source");
  if (raw === null || raw === "" || raw === "sqlite") return { source: sources.sqlite, error: null };
  if (raw === "demo") return { source: sources.demo, error: null };
  return { source: null, error: "未知数据源：仅支持 sqlite 或 demo" };
}

function applySecurityHeaders(res: ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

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

function sendText(res: ServerResponse, status: number, text: string, headOnly: boolean): void {
  const buffer = Buffer.from(text, "utf8");
  applySecurityHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Length", buffer.length);
  res.setHeader("Cache-Control", "no-store");
  res.end(headOnly ? undefined : buffer);
}

function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function contentTypeFor(file: string): string {
  const ext = extname(file).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "text/javascript; charset=utf-8";
  if (ext === ".map") return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !rel.includes(`..${sep}`);
}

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

function readTestTime(source: LearningSource, config: LearnConfig, runId: string) {
  const missing = { startedAt: null, endedAt: null };
  if (source.isDemo || !/^[a-z0-9_-]+$/i.test(runId)) return missing;
  try {
    const file = realpathSync(join(config.runsRoot, runId, "summary.json"));
    if (!isInside(realpathSync(config.runsRoot), file)) return missing;
    const summary: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (!isJsonObject(summary) || summary.runId !== runId) return missing;
    const start = Date.parse(jsonString(summary.startedAt) ?? "");
    const end = Date.parse(jsonString(summary.endedAt) ?? "");
    if (!Number.isFinite(start)) return missing;
    return {
      startedAt: new Date(start).toISOString(),
      endedAt: end >= start ? new Date(end).toISOString() : null,
    };
  } catch {
    return missing;
  }
}

function testTimeLabel(run: { createdAt: string }, startedAt: string | null): string {
  return startedAt ? `${formatDateTime(startedAt)} 开始` : `${formatDateTime(run.createdAt)}（记录时间）`;
}

function listTestRuns(source: LearningSource, config: LearnConfig) {
  const names = new Map(source.listSiteInfos().map(({ site, name }) => [site, name]));
  return source.listRuns().map((run) => {
    const { startedAt, endedAt } = readTestTime(source, config, run.runId);
    const steps = source.listSteps(run.chainId);
    const task = source.getRawRun(run.runId).targetName || (steps.length === 1 ? steps[0]?.instruction : null);
    const elapsed = startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : null;
    return {
      chainId: run.chainId, runId: run.runId, site: run.site, siteName: names.get(run.site) ?? run.site,
      startedAt, endedAt, createdAt: run.createdAt, durationMs: elapsed ?? (run.durationMs > 0 ? run.durationMs : null),
      status: run.status, statusLabel: runStatusLabel(run.status), failureSource: run.failureSource,
      method: METHOD_LABELS[normalizeMethodType(run.strategyType)], strategy: run.strategy,
      task: task || null, stepsCount: steps.length, tokenTotal: run.tokenIn + run.tokenOut,
    };
  }).sort((a, b) => Date.parse(b.startedAt ?? b.createdAt) - Date.parse(a.startedAt ?? a.createdAt) || compareChainIds(b.chainId, a.chainId));
}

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
        readOnly: !options.reviews || selected.source.isDemo,
        collectionReadOnly: true,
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
    sendJson(res, 200, { source: source.kind, demo: source.isDemo, taskCenter:!!options.tasks && !source.isDemo, ...data, testRuns: listTestRuns(source, config), warnings: source.getWarnings() }, headOnly);
    return;
  }

  if (pathname === "/api/chains" || pathname.startsWith("/api/chains/")) {
    const original = source.getChainCatalog?.() ?? {
      available: false,
      reason: "当前数据源无可用的链路落库，尚无已归属数据；仍可查看原始运行。",
      chains: [],
      pending: { count: 0, runs: [] },
    };
    const local = options.reviews && !source.isDemo ? withReviews(source,config,options.reviews,original) : null;
    const catalog = local?.catalog ?? original;
    if (pathname === "/api/chains") {
      sendJson(res, 200, { source: source.kind, demo: source.isDemo, generatedAt: new Date().toISOString(), ...catalog }, headOnly);
      return;
    }
    const rawCode = pathname.slice("/api/chains/".length);
    const chainCode = decodeSegment(rawCode);
    if (!chainCode || chainCode.includes("/")) {
      sendJson(res, 400, { error: { code: "bad_request", message: "链路编码参数非法" } }, headOnly);
      return;
    }
    const rawFilter = {
      siteId: normalizeChainFilterValue(url.searchParams.get("site")),
      functionCode: normalizeChainFilterValue(url.searchParams.get("function")),
    };
    const dataset = catalog.available ? local?.dataset(chainCode) ?? source.getChainDataset?.(chainCode) ?? null : null;
    if (!dataset) {
      if (catalog.available) {
        sendJson(res, 404, { error: { code: "chain_not_found", message: `未找到链路：${chainCode}` } }, headOnly);
        return;
      }
      sendJson(
        res,
        200,
        {
          source: source.kind,
          demo: source.isDemo,
          generatedAt: new Date().toISOString(),
          available: false,
          reason: catalog.reason,
          chain: { chainCode, name: "", versions: [] },
          actions: [],
          filters: rawFilter,
          options: { sites: [], functions: [] },
          choices: { sites: [], functions: [] },
          summary: zeroChainSummary(),
          runs: [],
          steps: [],
          alignment: { aligned: [], singleSite: [], incomplete: [] },
          zeroStepFailed: [],
          pending: catalog.pending,
        },
        headOnly,
      );
      return;
    }
    const slice = buildChainSlice(dataset, rawFilter);
    sendJson(
      res,
      200,
      {
        source: source.kind,
        demo: source.isDemo,
        generatedAt: new Date().toISOString(),
        available: true,
        reason: "",
        chain: { chainCode: dataset.chainCode, name: dataset.chainName, versions: dataset.versions },
        actions: dataset.actions,
        ...slice,
        pending: catalog.pending,
      },
      headOnly,
    );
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
    detail.createdAtLabel = testTimeLabel(run, readTestTime(source, config, run.runId).startedAt);
    for (const item of detail.history) {
      item.createdAtLabel = testTimeLabel(item, readTestTime(source, config, item.runId).startedAt);
    }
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
      const taskRequest = url.pathname === "/api/learning-tasks" && options.tasks;
      const trialRequest = url.pathname === "/api/trials" && options.tasks;
      const skillPath = url.pathname === "/api/skills" && options.tasks && options.config.reviewPath;
      if ((url.pathname === "/api/attribution" || taskRequest || trialRequest || skillPath) && options.reviews && ["GET","POST","HEAD"].includes(method)) {
        const operation = skillPath
          ? handleSkills(req,url,options.sqlite,skillPath)
          : trialRequest
          ? handleTrial(req,url,options.config.projectRoot,trialRequest)
          : taskRequest
          ? handleLearningTask(req,url,options.sqlite,options.config,options.reviews,taskRequest)
          : handleReview(req,url,options.sqlite,options.config,options.reviews);
        void operation
          .then(body => sendJson(res,200,body,method==="HEAD"))
          .catch((error: unknown) => {
            const known = error instanceof ReviewError;
            if (!known) console.error("[learn] 学习库处理失败", error);
            sendJson(res,known?error.status:500,{error:{message:known?error.message:"学习库处理失败，请重新加载并检查本机服务。"}},method==="HEAD");
          });
        return;
      }
      if (method !== "GET" && method !== "HEAD") {
        applySecurityHeaders(res);
        res.setHeader("Allow", "GET, HEAD");
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "此接口不支持该方法" } }, false);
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

export function startServer(
  options: RequestHandlerOptions & { port?: number },
): Promise<RunningApp> {
  const { reviewPath, dbPath } = options.config;
  if (reviewPath && (resolve(reviewPath).toLowerCase() === resolve(dbPath).toLowerCase() ||
    (existsSync(reviewPath) && existsSync(dbPath) && statSync(reviewPath).ino === statSync(dbPath).ino && statSync(reviewPath).dev === statSync(dbPath).dev))) {
    throw new Error("归属库必须与业务库分开。");
  }
  const reviews = reviewPath ? new AttributionStore(reviewPath) : undefined;
  let tasks: LearningTaskStore | undefined;
  try { if (reviewPath) tasks = new LearningTaskStore(reviewPath); }
  catch(error) { reviews?.close(); throw error; }
  const handler = createRequestHandler({ ...options, reviews, tasks });
  const server = createServer(handler);
  const port = options.port ?? options.config.port;
  const host = options.config.host;
  return new Promise((resolveStart, rejectStart) => {
    server.once("error", (error) => {
      tasks?.close();
      reviews?.close();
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
              tasks?.close();
              reviews?.close();
              options.sqlite.close();
              options.demo.close();
              resolveClose();
            });
          }),
      });
    });
  });
}
