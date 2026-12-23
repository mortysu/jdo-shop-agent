import { existsSync, readFileSync } from "node:fs";
import {
  categoryGroup,
  isJsonObject,
  jsonArray,
  jsonNumber,
  jsonString,
  type RunRecord,
  type SiteConfigEntry,
  type SiteConfigFile,
  type SiteInfo,
} from "../../domain/types.mts";
import { text } from "./rows.mts";

interface LoadedSiteConfig {
  config: SiteConfigFile;
  warning: string | null;
}

export function readSiteConfig(path: string): LoadedSiteConfig {
  const empty: SiteConfigFile = {
    version: 1,
    updated: "",
    description: "",
    rules: {},
    sites: [],
  };
  if (!existsSync(path)) return { config: empty, warning: "站点配置表不存在，矩阵只展示有运行记录的站点" };
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isJsonObject(parsed)) return { config: empty, warning: "站点配置表顶层不是对象，已忽略" };
    const rules: Record<string, string> = {};
    if (isJsonObject(parsed.rules)) {
      for (const [key, value] of Object.entries(parsed.rules)) {
        const text = jsonString(value);
        if (text !== null) rules[key] = text;
      }
    }
    const sites: SiteConfigEntry[] = [];
    for (const rawSite of jsonArray(parsed.sites)) {
      if (!isJsonObject(rawSite)) continue;
      const id = jsonString(rawSite.id);
      const name = jsonString(rawSite.name);
      const category = jsonString(rawSite.category);
      if (!id || !name || !category) continue;
      const domains = jsonArray(rawSite.domains)
        .map((domain) => jsonString(domain))
        .filter((domain): domain is string => Boolean(domain));
      const actions = jsonArray(rawSite.actions)
        .map((action) => jsonString(action))
        .filter((action): action is string => Boolean(action));
      const stopFlags = jsonArray(rawSite.stopFlags)
        .map((flag) => jsonString(flag))
        .filter((flag): flag is string => Boolean(flag));
      sites.push({
        id,
        name,
        category,
        channel: jsonString(rawSite.channel) ?? "browser",
        domains,
        entry: jsonString(rawSite.entry) ?? "",
        readTier: jsonString(rawSite.readTier) ?? "",
        actions,
        stopFlags,
        status: jsonString(rawSite.status) ?? "",
        api: jsonString(rawSite.api) ?? undefined,
        protection: jsonString(rawSite.protection) ?? undefined,
      });
    }
    return {
      config: {
        version: jsonNumber(parsed.version) ?? 1,
        updated: jsonString(parsed.updated) ?? "",
        description: jsonString(parsed.description) ?? "",
        rules,
        sites,
      },
      warning: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { config: empty, warning: `站点配置表解析失败：${message}` };
  }
}

export function collectSiteInfos(config: SiteConfigFile, runs: RunRecord[]): SiteInfo[] {
  const runsBySite = new Map<string, RunRecord[]>();
  for (const run of runs) {
    const list = runsBySite.get(run.site) ?? [];
    list.push(run);
    runsBySite.set(run.site, list);
  }
  const infos: SiteInfo[] = [];
  const usedKeys = new Set<string>();
  for (const site of config.sites) {
    const key = site.domains.find((domain) => runsBySite.has(domain)) ?? site.domains[0] ?? site.id;
    if (usedKeys.has(key)) continue;
    usedKeys.add(key);
    infos.push({
      site: key,
      name: site.name,
      category: site.category,
      categoryGroup: categoryGroup(site.category),
      channel: site.channel,
      entry: site.entry,
      domains: site.domains,
      configured: true,
      runCount: runsBySite.get(key)?.length ?? 0,
      statusText: site.status,
    });
  }
  for (const [siteKey, siteRuns] of runsBySite) {
    if (usedKeys.has(siteKey)) continue;
    const latest = siteRuns[siteRuns.length - 1];
    const purpose = latest?.purpose ?? "";
    const category = purpose === "shopping" ? "shopping" : purpose.startsWith("reservation") ? purpose : "unknown";
    infos.push({
      site: siteKey,
      name: siteKey,
      category,
      categoryGroup: categoryGroup(category),
      channel: latest?.channel || "browser",
      entry: latest?.urlStart ?? "",
      domains: [siteKey],
      configured: false,
      runCount: siteRuns.length,
      statusText: "有运行记录，未在站点配置表中",
    });
  }
  return infos;
}
