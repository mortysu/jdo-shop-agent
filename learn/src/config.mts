import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

export interface LearnConfig {
  learnRoot: string;
  projectRoot: string;
  dbPath: string;
  reviewPath?: string;
  evidenceRoot: string;
  runsRoot: string;
  siteConfigPath: string;
  webRoot: string;
  publicRoot: string;
  overridesPath: string;
  host: string;
  port: number;
}

export function parsePort(raw: string | undefined): number {
  if (!raw) return 4318;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) return 4318;
  return value;
}

export function parseHost(raw: string | undefined): string {
  if (raw === "127.0.0.1" || raw === "localhost" || raw === "::1") return raw;
  return "127.0.0.1";
}

export function createConfig(overrides: Partial<LearnConfig> = {}): LearnConfig {
  const learnRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
  const projectRoot = resolve(learnRoot, "..");
  const base: LearnConfig = {
    learnRoot,
    projectRoot,
    dbPath: join(projectRoot, "db", "ops.sqlite"),
    evidenceRoot: join(projectRoot, "sites", "evidence"),
    runsRoot: join(projectRoot, "midscene_run", "test-results"),
    siteConfigPath: join(projectRoot, "sites", "sites.config.json"),
    webRoot: join(learnRoot, "web"),
    publicRoot: join(learnRoot, "public"),
    overridesPath: join(learnRoot, "data", "step-mappings.json"),
    host: parseHost(process.env.LEARN_HOST),
    port: parsePort(process.env.LEARN_PORT),
  };
  return { ...base, ...overrides };
}
