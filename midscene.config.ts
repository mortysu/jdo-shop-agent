import { fileURLToPath } from 'node:url';
import { AndroidAgent, agentFromAdbDevice } from '@midscene/android';
import { agentOverConnectProtocol } from '@midscene/connect';
import { Agent } from '@midscene/core/agent';
import type { NodeExecutionContext } from '@midscene/test';
import { defineNode, z } from '@midscene/test';
import { defineFileSetup, defineProjectSetup, defineTestProject } from '@midscene/test/config';
import { createMidsceneNodes } from '@midscene/test/midscene';
import { PlaywrightAgent } from '@midscene/web/playwright/agent';
import { config as loadEnv } from 'dotenv';
import { type Browser, type Page, chromium } from 'playwright';

// 加载 .env：模型(豆包 Seed 家族)、设备串号、ADB 路径等
loadEnv({ path: fileURLToPath(new URL('.env', import.meta.url)) });

// ============ Android 项目：小米平板（模拟车机）/ 8255 车机 ============
// L3 兜底的"屏级"通道：adb 驱动设备，模型看截图+控件树做决策。
// 平板阶段 ANDROID_DEVICE_ID 用串号；台架 8255 改成车机 IP:5555（.env 中改）。
interface AndroidFileContext {
  agent: AndroidAgent;
}

const androidSetup = defineFileSetup<AndroidFileContext, undefined>({
  name: 'android',
  async setup({ env, onTeardown }) {
    const agent = await agentFromAdbDevice(env.ANDROID_DEVICE_ID || undefined);
    onTeardown(() => agent.destroy());
    return { agent };
  },
});

const getAndroidAgent = ({
  context,
}: NodeExecutionContext<unknown, AndroidFileContext>) => context.agent;

// 在设备浏览器中打开网页（YAML 的 beforeEach 引用此 Node）
const openUrlInputSchema = z.strictObject({ url: z.string() });
const deviceOpenUrl = defineNode<typeof openUrlInputSchema, void, AndroidFileContext>({
  name: 'device.openUrl',
  title: 'Open a URL in the device browser',
  description: 'Navigate the device browser to the given URL.',
  inputSchema: openUrlInputSchema,
  async execute({ context, input, signal }) {
    signal.throwIfAborted();
    await context.agent.launch(input.url);
    return { summary: `Opened ${input.url}` };
  },
});

// ============ Connect 项目：CDP 桥接车机 JDO Browser（台架 8255 主通道） ============
// 相比 android 通道，connect 带 DOM 上下文，grounding 更准；台架上优先用这条。
interface ConnectFileContext {
  agent: Agent;
}

const connectSetup = defineFileSetup<ConnectFileContext, undefined>({
  name: 'connect',
  async setup({ env, onTeardown }) {
    const agent = await agentOverConnectProtocol({
      url: env.MIDSCENE_CONNECT_URL || undefined,
      token: env.MIDSCENE_CONNECT_TOKEN || undefined,
    });
    onTeardown(() => agent.destroy());
    return { agent };
  },
});

const getConnectAgent = ({
  context,
}: NodeExecutionContext<unknown, ConnectFileContext>) => context.agent;

// ============ Web 项目：Playwright + 系统 Edge（本机开发 L2 适配器用） ============
// 不依赖平板/车机，本机即可验证 DOM 级站点适配器的选择器与流程。
interface WebFileContext {
  page: Page;
  agent?: PlaywrightAgent;
}

interface WebProjectContext {
  browser: Browser;
}

// 惰性创建 Agent，同一文件内复用
const getWebAgent = ({ context }: NodeExecutionContext<unknown, WebFileContext>) => {
  context.agent ??= new PlaywrightAgent(context.page);
  return context.agent;
};

// 每个 Project 一次：启动共享浏览器（channel=msedge 用系统 Edge，不下载 Chromium）
const webProjectSetup = defineProjectSetup<WebProjectContext>({
  name: 'web-browser',
  async setup({ env, onTeardown }) {
    const browser = await chromium.launch({
      channel: 'msedge',
      headless: env.HEADLESS !== 'false',
    });
    onTeardown(() => browser.close());
    return { browser };
  },
});

// 每个测试文件一次：创建独立会话与页面
const webFileSetup = defineFileSetup<WebFileContext, WebProjectContext>({
  name: 'web-file',
  async setup({ projectContext, signal, onTeardown }) {
    if (!projectContext)
      throw new Error('Web project setup did not create a browser.');
    const browserContext = await projectContext.browser.newContext();
    onTeardown(() => browserContext.close());
    signal.throwIfAborted();
    const page = await browserContext.newPage();
    const context: WebFileContext = { page };
    onTeardown(async () => {
      await context.agent?.destroy();
    });
    return { context };
  },
});

// 页面导航节点（供 beforeEach 引用）
const browserOpenInputSchema = z.strictObject({ url: z.string() });
const browserOpen = defineNode<typeof browserOpenInputSchema, void, WebFileContext>({
  name: 'browser.open',
  title: 'Navigate the browser to a URL',
  description: 'Open the given URL in the Playwright-controlled browser.',
  inputSchema: browserOpenInputSchema,
  async execute({ context, input, signal }) {
    signal.throwIfAborted();
    await context.page.goto(input.url);
    return { summary: `Navigated to ${input.url}` };
  },
});

export default defineTestProject({
  projects: [
    {
      // 平板/车机屏级通道：Yodobashi 首验链路在这里
      name: 'android',
      fileSetup: androidSetup,
      maxConcurrentFiles: 1,
      files: { include: ['cases/android/**/*.{yaml,yml}'] },
    },
    {
      // 台架 8255 的 CDP 主通道：用例放 cases/connect/
      name: 'connect',
      fileSetup: connectSetup,
      maxConcurrentFiles: 1,
      files: { include: ['cases/connect/**/*.{yaml,yml}'] },
    },
    {
      // 本机浏览器：L2 适配器开发用，用例放 cases/web/
      name: 'web',
      setup: webProjectSetup,
      fileSetup: webFileSetup,
      maxConcurrentFiles: 1,
      files: { include: ['cases/web/**/*.{yaml,yml}'] },
    },
  ],
  nodes: [
    deviceOpenUrl,
    browserOpen,
    ...createMidsceneNodes<AndroidFileContext>({
      namespace: 'android',
      agentClass: AndroidAgent,
      getAgent: getAndroidAgent,
    }),
    ...createMidsceneNodes<ConnectFileContext>({
      namespace: 'connect',
      agentClass: Agent,
      getAgent: getConnectAgent,
    }),
    ...createMidsceneNodes<WebFileContext>({
      namespace: 'web',
      agentClass: PlaywrightAgent,
      getAgent: getWebAgent,
    }),
  ],
  test: { maxConcurrentFiles: 1, bail: 1, testTimeout: 720_000 },
});
