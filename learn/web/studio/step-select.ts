import type { StepView } from "../api.js";

/** 步骤定位结果：明确命中、未指定（由调用方取默认）或明确非法/有歧义（必须提示，不回落）。 */
export type StepPick =
  | { kind: "found"; step: StepView }
  | { kind: "unspecified" }
  | { kind: "invalid"; reason: string };

interface StepIdentity {
  id: string;
  seq: number;
}

/** 按 step_log_id 字符串优先、旧 seq 兼容的规则解析定位参数。
 * - stepLog 精确匹配主键，不做数字转换，保留前导零与非数字 ID；
 * - 同时给出 seq 时必须与主键对应记录的 seq 一致；
 * - 只给 seq 时仅在该 seq 唯一对应一条记录时命中，重复即报歧义并列出候选 step_log_id；
 * - 非法或歧义一律返回 invalid，绝不回落到第一条。
 */
export function pickStep<T extends StepIdentity>(
  items: readonly T[],
  params: URLSearchParams,
  scope: string,
): { kind: "found"; item: T } | { kind: "unspecified" } | { kind: "invalid"; reason: string } {
  const rawLog = params.get("stepLog");
  const rawSeq = params.get("seq");
  const hasLog = rawLog !== null && rawLog.trim() !== "";
  const hasSeq = rawSeq !== null && rawSeq.trim() !== "";
  if (!hasLog && !hasSeq) return { kind: "unspecified" };

  let seqNum: number | null = null;
  let seqText = "";
  if (hasSeq) {
    seqText = rawSeq!.trim();
    if (!/^\d+$/.test(seqText) || Number(seqText) <= 0) {
      return { kind: "invalid", reason: `${scope}链接里的序号 seq “${seqText}” 不是正整数，无法定位记录。` };
    }
    seqNum = Number(seqText);
  }

  if (hasLog) {
    const id = rawLog!.trim();
    const matched = items.find((item) => item.id === id);
    if (!matched) {
      return {
        kind: "invalid",
        reason: `步骤日志 step_log_id “${id}” 不属于本次运行（${scope}），无法定位该记录。`,
      };
    }
    if (seqNum !== null && matched.seq !== seqNum) {
      return {
        kind: "invalid",
        reason: `链接里的 seq ${seqNum} 与 step_log_id ${id} 对应的 seq ${matched.seq} 不一致，未打开任何记录。`,
      };
    }
    return { kind: "found", item: matched };
  }

  const matches = items.filter((item) => item.seq === seqNum);
  if (matches.length === 0) {
    return {
      kind: "invalid",
      reason: `${scope} 里没有序号为 ${seqNum} 的记录；未回退到其他记录。`,
    };
  }
  if (matches.length > 1) {
    const ids = matches.map((item) => item.id).join("、");
    return {
      kind: "invalid",
      reason: `${scope} 的 seq ${seqNum} 对应多条记录（step_log_id：${ids}），请改用 step_log_id 精确定位，未回落到第一条。`,
    };
  }
  return { kind: "found", item: matches[0]! };
}
