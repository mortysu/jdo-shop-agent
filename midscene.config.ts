import { fileURLToPath } from 'node:url';
import { AndroidAgent, agentFromAdbDevice } from '@midscene/android';
import { agentOverConnectProtocol } from '@midscene/connect';
import { Agent } from '@midscene/core/agent';
import type { NodeExecutionContext } from '@midscene/test';
import { defineNode, z } from '@midscene/test';
import { defineFileSetup, defineProjectSetup, defineTestProject } from '@midscene/test/config';
import { createMidsceneNodes } from '@midscene/test/midscene';
import { PlaywrightAgent } from '@midscene/web/playwright/agent';
import { AgentOverChromeBridge } from '@midscene/web/bridge-mode';
import { config as loadEnv } from 'dotenv';
import { type Browser, type Page, chromium } from 'playwright';

loadEnv({ path: fileURLToPath(new URL('.env', import.meta.url)) });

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

interface BridgeFileContext {
  agent: AgentOverChromeBridge;
}

const bridgeSetup = defineFileSetup<BridgeFileContext, undefined>({
  name: 'bridge',
  async setup({ onTeardown }) {
    const agent = new AgentOverChromeBridge();
    onTeardown(() => agent.destroy());
    return { agent };
  },
});

const getBridgeAgent = ({
  context,
}: NodeExecutionContext<unknown, BridgeFileContext>) => context.agent;

const bridgeOpenUrl = defineNode<typeof openUrlInputSchema, void, BridgeFileContext>({
  name: 'bridge.openUrl',
  title: 'Open a URL in the bridged real browser',
  description: 'Connect a new tab with the given URL through the Chrome bridge.',
  inputSchema: openUrlInputSchema,
  async execute({ context, input, signal }) {
    signal.throwIfAborted();
    await context.agent.connectNewTabWithUrl(input.url);
    return { summary: `Opened ${input.url} in the bridged browser` };
  },
});

interface WebFileContext {
  page: Page;
  agent?: PlaywrightAgent;
}

interface WebProjectContext {
  browser: Browser;
}

const getWebAgent = ({ context }: NodeExecutionContext<unknown, WebFileContext>) => {
  context.agent ??= new PlaywrightAgent(context.page);
  return context.agent;
};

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
    return context;
  },
});

const browserOpenInputSchema = z.strictObject({ url: z.string() });
const browserOpen = defineNode<typeof browserOpenInputSchema, void, WebFileContext>({
  name: 'browser.open',
  title: 'Navigate the browser to a URL',
  description: 'Open the given URL in the Playwright-controlled browser.',
  inputSchema: browserOpenInputSchema,
  async execute({ context, input, signal }) {
    signal.throwIfAborted();
    let lastErr: unknown;
    for (let i = 0; i < 3; i++) {
      signal.throwIfAborted();
      try {
        await context.page.goto(input.url);
        return { summary: `Navigated to ${input.url}` };
      } catch (e) {
        lastErr = e;
        if (i < 2 && /ERR_CONNECTION|ERR_HTTP2|Timeout|net::/.test(String(e))) await new Promise(r => setTimeout(r, 3000));
        else throw e;
      }
    }
    throw lastErr;
  },
});

export default defineTestProject({
  projects: [
    {
      name: 'android',
      fileSetup: androidSetup,
      maxConcurrentFiles: 1,
      files: { include: ['cases/android/**/*.{yaml,yml}'] },
    },
    {
      name: 'bridge',
      fileSetup: bridgeSetup,
      maxConcurrentFiles: 1,
      files: { include: ['cases/bridge/**/*.{yaml,yml}'] },
    },
    {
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
    bridgeOpenUrl,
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
    ...createMidsceneNodes<BridgeFileContext>({
      namespace: 'bridge',
      agentClass: AgentOverChromeBridge,
      getAgent: getBridgeAgent,
    }),
    ...createMidsceneNodes<WebFileContext>({
      namespace: 'web',
      agentClass: PlaywrightAgent,
      getAgent: getWebAgent,
    }),
  ],
  test: { maxConcurrentFiles: 1, bail: 1, testTimeout: 720_000 },
});
