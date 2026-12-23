import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import type { RunReview } from "../../web/api.ts";
import { ReviewError, localCode } from "../domain/attribution.mts";

interface EventRow { decision: string; saved_at: string; op: "bind" | "revoke" }

export function identity(run: { chainId: string; site: string; runId: string; createdAt: string }): string {
  return JSON.stringify([run.chainId, run.site, run.runId, run.createdAt]);
}

function decode(row: EventRow) {
  return { review: JSON.parse(row.decision) as RunReview, at: row.saved_at, operation: row.op };
}

export class AttributionStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    try { this.db.exec(readFileSync(new URL("../../sql/006_attribution.sql", import.meta.url), "utf8")); }
    catch (error) { this.db.close(); throw error; }
  }

  history(key: string) {
    const rows = this.db.prepare("SELECT * FROM review_events WHERE run_key=? ORDER BY revision DESC").all(key);
    return (rows as EventRow[]).map(decode);
  }

  active(): Map<string, RunReview> {
    const rows = this.db.prepare("SELECT * FROM current_reviews WHERE op='bind' ORDER BY saved_at DESC").all();
    return new Map((rows as (EventRow & { run_key: string })[]).map(row => [row.run_key, decode(row).review]));
  }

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

  close(): void { this.db.close(); }
}
