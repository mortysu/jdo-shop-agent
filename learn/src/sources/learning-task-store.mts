import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import type { LearningTask, TaskSummary, TrialRun } from "../../web/api.ts";
import { ReviewError } from "../domain/attribution.mts";

/** 解码仅由服务端写入的任务快照，不接受外部文件导入。 */
function decode(row: unknown): LearningTask {
  return JSON.parse((row as {snapshot:string}).snapshot) as LearningTask;
}

/** 任务修订单独存放在学习库中，不创建或更新任何采集记录。 */
export class LearningTaskStore {
  private readonly db: DatabaseSync;

  /** 打开已检查过的学习库路径并初始化任务表，失败时释放资源。 */
  constructor(path: string) {
    this.db=new DatabaseSync(path);
    try {
      this.db.exec(readFileSync(new URL("../../sql/007_learning_tasks.sql",import.meta.url),"utf8"));
      this.db.exec(readFileSync(new URL("../../sql/008_trials.sql",import.meta.url),"utf8"));
    }
    catch(error) { this.db.close(); throw error; }
  }

  /** 返回最近更新在前的任务摘要，列表不携带验证证据和明细。 */
  list(): TaskSummary[] {
    return this.db.prepare("SELECT snapshot FROM learning_task_latest ORDER BY updated_at DESC, task_id").all().map(row=>{
      const {checks,reference,createdAt,plannedAt,...summary}=decode(row);
      return summary;
    });
  }

  /** 按精确任务编号读取最新版本，找不到时返回明确的 404。 */
  get(id: string): LearningTask {
    const row=this.db.prepare("SELECT snapshot FROM learning_task_latest WHERE task_id=?").get(id);
    if (!row) throw new ReviewError(404,"找不到该学习任务，请返回任务中心。");
    return decode(row);
  }

  /** 追加一次修订，并发提交同一版本时由联合主键拦截后到的写入。 */
  append(task: LearningTask): LearningTask {
    const result=this.db.prepare(
      "INSERT INTO learning_task_revisions(task_id, revision, updated_at, snapshot) VALUES (?,?,?,?) ON CONFLICT(task_id,revision) DO NOTHING"
    ).run(task.id,task.revision,task.updatedAt,JSON.stringify(task));
    if (!result.changes) throw new ReviewError(409,"任务已经在其他窗口保存，请重新打开核对。");
    return task;
  }

  /** 试运行完成后原子保存报告，使用启动时的任务修订，不写回任务状态。 */
  saveTrial(run: TrialRun): TrialRun {
    this.db.prepare("INSERT INTO local_trials(trial_id,task_id,revision,started_at,report) VALUES(?,?,?,?,?)")
      .run(run.id,run.taskId,run.revision,run.startedAt,JSON.stringify(run));
    return run;
  }

  /** 按精确任务编号读取时间倒序的试运行报告；任务不存在时与详情接口一致返回 404。 */
  trials(id: string):TrialRun[] {
    this.get(id);
    const rows=this.db.prepare("SELECT report FROM local_trials WHERE task_id=? ORDER BY started_at DESC, rowid DESC").all(id);
    return rows.map(row=>JSON.parse((row as {report:string}).report) as TrialRun);
  }

  /** 释放仅用于本机任务表的连接。 */
  close(): void { this.db.close(); }
}
