export function jpegSize(buf: Buffer): { w: number; h: number } {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return { w: 0, h: 0 };
    i += 2 + len;
  }
  return { w: 0, h: 0 };
}

export function actionType(t: Record<string, unknown>): string {
  const k = `${t.type}/${t.subType ?? ""}`;
  if (k.includes("Plan")) return "plan";
  if (k.includes("Locate")) return "locate";
  if (k.includes("Tap")) return "tap";
  if (k.includes("Input")) return "input";
  if (k.includes("Scroll")) return "swipe";
  if (k.includes("Assert")) return "assert";
  if (k.includes("WaitFor")) return "wait";
  if (k.includes("Query")) return "query";
  if (k.includes("Launch")) return "launch";
  return k;
}
