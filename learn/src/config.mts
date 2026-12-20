import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

/** 站点学习后台的运行配置；所有路径都从本文件位置推导，不读取 .env。 */
export interface LearnConfig {
  learnRoot: string;
  projectRoot: string;
  dbPath: string;
  /** 仅本机入口显式指定独立归属库，导出器与其他只读调用方保持关闭。 */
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

/** 读取端口环境变量；非法值直接回退默认端口，避免服务意外暴露到公网。 */
export function parsePort(raw: string | undefined): number {
  if (!raw) return 4318;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) return 4318;
  return value;
}

/** 只绑定本机回环地址；即使环境变量写了其他地址也强制回到 127.0.0.1。 */
export function parseHost(raw: string | undefined): string {
  if (raw === "127.0.0.1" || raw === "localhost" || raw === "::1") return raw;
  return "127.0.0.1";
}

/** 创建独立应用的配置对象；可注入覆盖项便于测试使用临时目录。 */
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
