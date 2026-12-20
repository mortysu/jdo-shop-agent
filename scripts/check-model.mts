/* ================= 模型 key 预检(带我去续费) =================
   豆包 Seed 调用被拦时,不再让人对着报错猜:直连一次,按报文分类原因,
   并自动打开火山方舟对应的续费/调整页(403/429 常被记混,以实际报文为准)。
   npm test 默认先跑本预检;单独跑:npm run check:model(不想自动开浏览器加 --no-open) */
import { spawn } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";

const NO_OPEN = process.argv.includes("--no-open");
loadEnv({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

const ARK = "https://console.volcengine.com/ark/region:cn-beijing";
const MODEL = process.env.MIDSCENE_MODEL_NAME || "";
const KEY = process.env.MIDSCENE_MODEL_API_KEY || "";
const BASE = (process.env.MIDSCENE_MODEL_BASE_URL || "").replace(/\/+$/, "");

function openUrl(url: string): void {
  const opts = { stdio: "ignore" as const, detached: true };
  if (process.platform === "win32") spawn("cmd.exe", ["/c", "start", "", url], { ...opts }).unref();
  else if (process.platform === "darwin") spawn("open", [url], opts).unref();
  else spawn("xdg-open", [url], opts).unref();
}

interface Diagnosis { ok: boolean; title: string; advice: string; url?: string }

/** 按响应分类:到量暂停 → 开通管理页;key 失效 → API Key 页;模型不对 → 开通管理页 */
function diagnose(status: number, code: string, message: string): Diagnosis {
  if (status === 200) return { ok: true, title: "Seed 调用正常", advice: "key 有效、额度在位,可跑 midscene 用例。" };
  if (code === "SetLimitExceeded") {
    return {
      ok: false,
      title: `HTTP ${status} SetLimitExceeded — ${MODEL} 用量达到设定上限,模型服务已暂停(安心体验模式)`,
      advice: "这就是 Seed 调用被拦的根因:开通时默认额度很小。去「开通管理」把该模型的用量上限调大或关闭安心体验模式,保存即生效,无需重装。",
      url: `${ARK}/openManagement`,
    };
  }
  if (status === 401 || status === 403) {
    return {
      ok: false,
      title: `HTTP ${status} ${code} — key 失效或无权限`,
      advice: "去「API Key 管理」换有效 key 写回 .env 的 MIDSCENE_MODEL_API_KEY;key 若没过期,查账号是否欠费。",
      url: `${ARK}/apiKey`,
    };
  }
  if (status === 404) {
    return {
      ok: false,
      title: `HTTP 404 — 模型不存在或未开通:${MODEL}`,
      advice: "确认 .env 的 MIDSCENE_MODEL_NAME 与方舟控制台的模型 ID 完全一致,且已在「开通管理」开通。",
      url: `${ARK}/openManagement`,
    };
  }
  return { ok: false, title: `HTTP ${status} ${code}`, advice: message || "未知响应,按原报文排查。" };
}

async function main(): Promise<number> {
  if (!MODEL || !KEY || !BASE) {
    console.error("✗ .env 缺模型配置:MIDSCENE_MODEL_NAME / MIDSCENE_MODEL_API_KEY / MIDSCENE_MODEL_BASE_URL(参照 .env.example)");
    return 1;
  }

  let res: Response;
  try {
    res = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "ping" }], max_tokens: 8 }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    console.error(`✗ 连不上模型端点 ${BASE}:${(e as Error).message}`);
    console.error("  网络/出口/代理问题——与 key 无关,先排查本机到该域名的连通性。");
    return 1;
  }

  const body = await res.text();
  let code = ""; let message = "";
  try { const e = (JSON.parse(body) as { error?: { code?: string; message?: string } }).error; code = e?.code || ""; message = e?.message || ""; } catch { /* 非 JSON 按原文处理 */ }
  const d = diagnose(res.status, code, message);

  if (d.ok) {
    console.log(`✓ ${d.title} — ${BASE} ${MODEL}`);
    return 0;
  }
  console.error(`✗ ${d.title}`);
  const account = /account \[([0-9]+)\]/.exec(message)?.[1];
  if (account) console.error(`  账号:${account}`);
  if (message) console.error(`  原报文:${message.slice(0, 300)}`);
  console.error(`  ${d.advice}`);
  if (d.url) {
    if (NO_OPEN) console.error(`  续费/调整入口(--no-open 未自动打开):${d.url}`);
    else { openUrl(d.url); console.error(`  → 已带你去:${d.url}(不想自动打开,下次加 --no-open)`); }
  }
  return 1;
}

main().then((code) => process.exit(code));
