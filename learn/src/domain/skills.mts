import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { checkDraft, makeDraft, template, technologies, type Entry } from "../../web/studio/dictionary.ts";
import { isJsonObject, type JsonObject, type SiteInfo } from "./types.mts";
import { ReviewError } from "./attribution.mts";

function invalid(message: string): never {
  throw new ReviewError(400, message);
}

function label(value: unknown, limit: number, optional = false): string {
  if (typeof value !== "string" || (!optional && !value.trim()) || value.length > limit) {
    invalid("请检查名称、标签或补救说明。");
  }
  return value.trim();
}

function checkParams(value: unknown, depth = 0): void {
  if (depth > 16) invalid("方法参数嵌套过深。");
  if (typeof value === "number" && !Number.isFinite(value)) invalid("方法参数包含无效数字。");
  if (typeof value === "string" && /^(?:bearer\s|https?:\/\/[^/\s]+@)/i.test(value.trim())) invalid("请移除方法参数中的凭据。");
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (/^(?:authorization|cookie|password|secret|token|apiKey|accessToken|refreshToken|clientSecret)$/i.test(key.replace(/[-_]/g, ""))) {
      invalid("请移除方法参数中的凭据。");
    }
    checkParams(child, depth + 1);
  }
}

function selection(raw: JsonObject, item: Entry) {
  if (!Array.isArray(raw.tags) || !raw.tags.length || raw.tags.length > 100) invalid("请检查步骤和动作标签。");
  const tags = raw.tags.map(tag => label(tag, 100));
  const name = label(raw.name, 48);
  const remedy = label(raw.remedy, 180, true);
  const m = raw.method;
  const common = { id: item.id, name, tags, remedy, requires: item.need, provides: item.give };
  if (item.kind === "action" && m === undefined) return { ...common, method: null };
  if (!isJsonObject(m) || !isJsonObject(m.params)) invalid("请选择方法并填写 JSON 参数对象。");
  const tech = technologies.find(t => t === m.tech);
  if (!tech) invalid("仅支持 API、DOM 或 GUI 方法。");
  checkParams(m.params);
  const method = { key: label(m.key, 100), tech, name: label(m.name, 60), params: m.params };
  item.primary = method.key;
  item.methods = [{ ...method, id: method.key }];
  return { ...common, method };
}

export function parseSkills(site: SiteInfo, input: unknown) {
  if (!isJsonObject(input) || input.schemaVersion !== 1 || typeof input.baseVersion !== "number" ||
      !Number.isSafeInteger(input.baseVersion) || input.baseVersion < 0) invalid("请检查格式版本与本站草稿版本。");
  const entries = template(site.categoryGroup === "reservation");
  const draft = makeDraft(entries);
  function ordered(value: unknown, allowed: string[]) {
    const remaining = new Set(allowed);
    if (!Array.isArray(value) || value.length !== remaining.size) invalid("请按本站模板完整提供动作与步骤。");
    return value.map(raw => {
      if (!isJsonObject(raw) || typeof raw.id !== "string" || !remaining.delete(raw.id)) invalid("动作或步骤重复、归属错误或不存在。");
      const item = entries.find(e => e.id === raw.id)!;
      return { raw, item, selected: selection(raw, item) };
    });
  }
  const actions = ordered(input.actions, draft.order).map(({ raw, item, selected }) => {
    if (selected.method && raw.skills !== undefined && (!Array.isArray(raw.skills) || raw.skills.length)) {
      invalid("整动作方法不能同时指定子步骤。");
    }
    const skills = selected.method ? [] : ordered(raw.skills, item.steps).map(step => ({
      ...step.selected, businessStep: step.item.business, guards: step.item.guards ?? [],
    }));
    draft.steps[item.id] = skills.map(s => s.id);
    return { ...selected, skills };
  });
  draft.order = actions.map(a => a.id);
  const [error] = checkDraft(entries, draft);
  if (error) invalid(error);
  return { baseVersion: input.baseVersion, actions };
}

type SkillDraft = ReturnType<typeof parseSkills>;

type Row = Record<string, string> & { version: number };
const chainCode = "studio.search_detail";

function saveVersion(db: DatabaseSync, kind: "chain" | "action" | "step",
    key: Record<string, string>, fields: Record<string, string>): string {
  const table = "learn_" + kind + "s";
  const id = kind + "_id";
  const where = Object.keys(key).map(k => k + "=?").join(" AND ");
  const previous = db.prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY version DESC LIMIT 1`)
    .get(...Object.values(key)) as Row | undefined;
  if (previous && Object.entries(fields).every(([k, v]) => previous[k] === v)) return previous[id];
  const next = randomUUID();
  const row = { ...key, ...fields, [id]: next, version: (previous?.version ?? 0) + 1, prev_id: previous?.[id] ?? null };
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .run(...Object.values(row));
  return next;
}

function saveDraft(db: DatabaseSync, site: SiteInfo, draft: SkillDraft) {
  const site_id = site.site;
  db.prepare("INSERT OR IGNORE INTO learn_sites(site_id,name,domain,category) VALUES (?,?,?,?)")
    .run(site_id, site.name, site_id, site.category);
  const actions = draft.actions.map((action, i) => {
    const steps = action.skills.map((skill, j) => {
      const step_code = site_id + "/" + skill.id;
      const step_id = saveVersion(db, "step", { step_code }, {
        name: skill.name, tags: JSON.stringify(skill.tags), methods: JSON.stringify([skill.method]),
        need_data: JSON.stringify(skill.requires), out_data: JSON.stringify(skill.provides),
        params: JSON.stringify({ businessStep: skill.businessStep, guards: skill.guards, remedy: skill.remedy }),
        param_schema_ver: "1",
      });
      return { order: j + 1, step_id, step_code };
    });
    const action_id = saveVersion(db, "action", { site_id, action_code: action.id }, {
      goal: action.name, tags: JSON.stringify(action.tags), steps: JSON.stringify(steps),
      methods: JSON.stringify(action.method ? [action.method] : []),
      input_data: JSON.stringify(action.requires), out_data: JSON.stringify(action.provides),
      fix_ways: JSON.stringify(action.remedy ? [action.remedy] : []),
    });
    return { order: i + 1, action_id };
  });
  saveVersion(db, "chain", { site_id, chain_code: chainCode }, {
    name: "搜索并查看详情", actions: JSON.stringify(actions),
  });
}

function findChain(db: DatabaseSync, site: string, version?: number) {
  return db.prepare(`SELECT chain_id, version, actions FROM learn_chains WHERE site_id=? AND chain_code=?
    AND version=coalesce(?,version) ORDER BY version DESC LIMIT 1`)
    .get(site, chainCode, version ?? null) as Row | undefined;
}

function compose(db: DatabaseSync, site: string, chain?: Row) {
  if (!chain) return { schemaVersion: 1, site, version: 0, actions: [] };
  const readAction = db.prepare("SELECT * FROM learn_actions WHERE action_id=? AND site_id=?");
  const readStep = db.prepare("SELECT * FROM learn_steps WHERE step_id=? AND step_code=?");
  const refs: { action_id: string }[] = JSON.parse(chain.actions);
  const actions = refs.map(({ action_id }) => {
    const a = readAction.get(action_id, site) as Row;
    const steps: { step_id: string; step_code: string }[] = JSON.parse(a.steps);
    return {
      id: a.action_code, actionId: action_id, version: a.version, name: a.goal,
      tags: JSON.parse(a.tags), remedy: JSON.parse(a.fix_ways)[0] ?? "",
      requires: JSON.parse(a.input_data), provides: JSON.parse(a.out_data), method: JSON.parse(a.methods)[0],
      skills: steps.map(({ step_id, step_code }) => {
        const s = readStep.get(step_id, step_code) as Row;
        return {
          id: step_code.slice(site.length + 1), stepId: step_id, version: s.version, name: s.name,
          tags: JSON.parse(s.tags), requires: JSON.parse(s.need_data), provides: JSON.parse(s.out_data),
          method: JSON.parse(s.methods)[0], ...JSON.parse(s.params),
        };
      }),
    };
  });
  return { schemaVersion: 1, site, chainId: chain.chain_id, version: chain.version, status: "草稿", actions };
}

export function skillPackage(path: string, site: SiteInfo, version?: number, draft?: SkillDraft) {
  const db = new DatabaseSync(path, { readOnly: !draft });
  try {
    const ready = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='learn_chains'").get();
    if (!draft) {
      const chain = ready ? findChain(db, site.site, version) : undefined;
      if (version && !chain) throw new ReviewError(404, "本站没有这个 Skill 版本。");
      return compose(db, site.site, chain);
    }
    if (!ready) db.exec(readFileSync(new URL("../../sql/001_schema.sql", import.meta.url), "utf8"));
    db.exec("BEGIN IMMEDIATE");
    const latest = findChain(db, site.site);
    if ((latest?.version ?? 0) !== draft.baseVersion) throw new ReviewError(409, "本站版本已更新，请重新打开并核对。");
    saveDraft(db, site, draft);
    const result = compose(db, site.site, findChain(db, site.site));
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}
