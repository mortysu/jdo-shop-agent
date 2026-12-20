import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import type { RunReview } from "../../web/api.ts";
import { ReviewError, localCode } from "../domain/attribution.mts";

interface EventRow { decision: string; saved_at: string; op: "bind" | "revoke" }

/** 以原始主键、站点、外部运行编号及记录时间共同标识一次采集，防止换库重号。 */
export function identity(run: { chainId: string; site: string; runId: string; createdAt: string }): string {
  return JSON.stringify([run.chainId, run.site, run.runId, run.createdAt]);
}

/** 还原本服务写入的记录；仅用于独立库，绝不反序列化客户端提供的历史。 */
function decode(row: EventRow) {
  return { review: JSON.parse(row.decision) as RunReview, at: row.saved_at, operation: row.op };
}

/** 只存人工判定与来源标识。运行正文和图片始终由原始只读数据源提供。 */
export class AttributionStore {
  private readonly db: DatabaseSync;

  /** 接收独立库路径，初始化追加式历史表，失败时释放句柄。 */
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    try { this.db.exec(readFileSync(new URL("../../sql/006_attribution.sql", import.meta.url), "utf8")); }
    catch (error) { this.db.close(); throw error; }
  }

  /** 返回指定运行的新到旧修订列表。 */
  history(key: string) {
    const rows = this.db.prepare("SELECT * FROM review_events WHERE run_key=? ORDER BY revision DESC").all(key);
    return (rows as EventRow[]).map(decode);
  }

  /** 读取尚未撤回的最新记录，按来源复合键索引，排除过期修订。 */
  active(): Map<string, RunReview> {
    const rows = this.db.prepare("SELECT * FROM current_reviews WHERE op='bind' ORDER BY saved_at DESC").all();
    return new Map((rows as (EventRow & { run_key: string })[]).map(row => [row.run_key, decode(row).review]));
  }

  /** 以写事务核对修订号和同编码版本名称；冲突时整次回滚，不会覆盖其他标签页的决定。 */
  append(key: string, review: RunReview, revoke: boolean): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.history(key)[0];
      if ((current?.review.revision ?? 0) !== review.revision || (revoke && current?.operation !== "bind")) {
        throw new ReviewError(409, "归属已变化，请重新打开核对。");
      }
      if (!revoke) {
        for (const [otherKey, other] of this.active()) {
          if (otherKey !== key && localCode(other) === localCode(review) && other.name !== review.name) {
            throw new ReviewError(409, `该编码与版本已命名为「${other.name}」，请统一名称或提高版本。`);
          }
        }
      }
      const next = { ...review, revision: review.revision + 1 };
      this.db.prepare("INSERT INTO review_events(run_key,revision,op,saved_at,decision) VALUES(?,?,?,?,?)")
        .run(key, next.revision, revoke ? "revoke" : "bind", new Date().toISOString(), JSON.stringify(next));
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  /** 关闭独立库；不影响已有业务库连接。 */
  close(): void { this.db.close(); }
}
