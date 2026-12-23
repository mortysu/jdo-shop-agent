import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function outputDirectory(): string {
  const path = fileURLToPath(new URL("../../demo_out", import.meta.url));
  mkdirSync(path, { recursive: true });
  return path;
}

export async function openProbe(headless = true) {
  const browser = await chromium.launch({ headless, channel: "msedge" });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" });
  return { browser, ctx };
}
