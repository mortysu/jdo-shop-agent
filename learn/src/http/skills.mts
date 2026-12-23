import type { IncomingMessage } from "node:http";
import { ReviewError } from "../domain/attribution.mts";
import { parseSkills, skillPackage } from "../domain/skills.mts";
import type { LearningSource } from "../domain/types.mts";
import { readDecision } from "./attribution.mts";

export async function handleSkills(req: IncomingMessage, url: URL, source: LearningSource, path: string) {
  if (source.isDemo || url.searchParams.get("source") !== "sqlite") {
    throw new ReviewError(403, "仅本机真实数据源支持 Skill 版本。");
  }
  const site = source.getSiteInfo(url.searchParams.get("site") ?? "");
  if (!site) throw new ReviewError(404, "找不到本站配置。");
  const version = url.searchParams.get("version");
  if (req.method === "POST") {
    if (version !== null) throw new ReviewError(400, "不能修改历史版本。");
    return skillPackage(path, site, undefined, parseSkills(site, await readDecision(req)));
  }
  if (version !== null && (!/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version)))) {
    throw new ReviewError(400, "请指定正整数版本号。");
  }
  return skillPackage(path, site, version === null ? undefined : Number(version));
}
