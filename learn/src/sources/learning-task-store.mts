import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import type { LearningTask, TaskSummary, TrialRun } from "../../web/api.ts";
import { ReviewError } from "../domain/attribution.mts";

function decode(row: unknown): LearningTask {
  return JSON.parse((row as {snapshot:string}).snapshot) as LearningTask;
}

export class LearningTaskStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db=new DatabaseSync(path);
    try {
      this.db.exec(readFileSync(new URL("../../sql/007_learning_tasks.sql",import.meta.url),"utf8"));
      this.db.exec(readFileSync(new URL("../../sql/008_trials.sql",import.meta.url),"utf8"));
    }
    catch(error) { this.db.close(); throw error; }
  }

  list(): TaskSummary[] {
    return this.db.prepare("SELECT snapshot FROM learning_task_latest ORDER BY updated_at DESC, task_id").all().map(row=>{
      const {checks,reference,createdAt,plannedAt,...summary}=decode(row);
      return summary;
    });
  }

  get(id: string): LearningTask {
    const row=this.db.prepare("SELECT snapshot FROM learning_task_latest WHERE task_id=?").get(id);
    if (!row) throw new ReviewError(404,"找不到该学习任务，请返回任务中心。");
    return decode(row);
  }

  append(task: LearningTask): LearningTask {
    const result=this.db.prepare(
      "INSERT INTO learning_task_revisions(task_id, revision, updated_at, snapshot) VALUES (?,?,?,?) ON CONFLICT(task_id,revision) DO NOTHING"
    ).run(task.id,task.revision,task.updatedAt,JSON.stringify(task));
    if (!result.changes) throw new ReviewError(409,"任务已经在其他窗口保存，请重新打开核对。");
    return task;
  }

  saveTrial(run: TrialRun): TrialRun {
    this.db.prepare("INSERT INTO local_trials(trial_id,task_id,revision,started_at,report) VALUES(?,?,?,?,?)")
      .run(run.id,run.taskId,run.revision,run.startedAt,JSON.stringify(run));
    return run;
  }

  trials(id: string):TrialRun[] {
    this.get(id);
    const rows=this.db.prepare("SELECT report FROM local_trials WHERE task_id=? ORDER BY started_at DESC, rowid DESC").all(id);
    return rows.map(row=>JSON.parse((row as {report:string}).report) as TrialRun);
  }

  close(): void { this.db.close(); }
}
