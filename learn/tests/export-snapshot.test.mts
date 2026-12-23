import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const learnRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
const script = join(learnRoot, "scripts", "export-snapshot.mts");

function runExport(args: string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: learnRoot, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

test("导出器目录保护：非空目录默认拒绝、非快照目录加 --replace 也拒绝，哨兵文件不变", () => {
  const dir = mkdtempSync(join(tmpdir(), "learn-export-guard-"));
  try {
    writeFileSync(join(dir, "sentinel.txt"), "keep-me", "utf8");
    const refused = runExport([dir]);
    assert.notEqual(refused.status, 0, "非空目录应非 0 退出");
    assert.ok(refused.output.includes("拒绝导出"), `应打印拒绝原因，实际：${refused.output.slice(0, 300)}`);
    assert.equal(readFileSync(join(dir, "sentinel.txt"), "utf8"), "keep-me", "拒绝时哨兵文件内容不得变化");
    assert.deepEqual(readdirSync(dir), ["sentinel.txt"], "拒绝时不得新增或删除任何文件");
    const refusedReplace = runExport(["--replace", dir]);
    assert.notEqual(refusedReplace.status, 0, "非快照目录加 --replace 也应拒绝");
    assert.ok(refusedReplace.output.includes("不是此前导出的快照"), `应说明不是快照目录，实际：${refusedReplace.output.slice(0, 300)}`);
    assert.equal(readFileSync(join(dir, "sentinel.txt"), "utf8"), "keep-me");
    assert.deepEqual(readdirSync(dir), ["sentinel.txt"]);
    const refusedProject = runExport(["--replace", learnRoot]);
    assert.notEqual(refusedProject.status, 0, "指向项目目录必须拒绝");
    assert.ok(refusedProject.output.includes("不能是项目目录"), `应说明不能是项目目录，实际：${refusedProject.output.slice(0, 300)}`);
    assert.equal(existsSync(join(learnRoot, "package.json")), true, "项目文件不能被删");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
