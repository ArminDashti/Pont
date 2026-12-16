import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_OPENCODE_GO_INFERENCE_BASE } from '@pont/opencode-go';

import { pontConfigKey } from '../config/pont.config.js';
import { ModelCatalogService, type CatalogModel } from '../models/model-catalog.service.js';
import { encodePontModelIdFromUpstream } from '../models/pont-model-id.js';
import { ProviderRegistry } from '../providers/provider-registry.service.js';
import { EligibleModelsService } from '../settings/eligible-models.service.js';
import type { ProviderKeysService } from '../settings/provider-keys.service.js';
import { UsageLimitsService } from '../settings/usage-limits.service.js';
import { SettingsRepository } from '../store/settings.repository.js';
import { UNLIMITED_USAGE_LIMITS, UsageLimitsRepository } from '../store/usage-limits.repository.js';
import { GatewayDatabase } from '../store/gateway-database.js';
import { UserModelsRepository } from '../store/user-models.repository.js';
import type { ServicesService } from '../settings/services.service.js';
import type { RequestLogInput, RequestLogRepository } from '../store/request-log.repository.js';
import type { RequestEventsService } from '../store/request-events.service.js';
import { SESSION_HEADER } from '../opencode-go/session.util.js';
import { ModelRoutingService } from './model-routing.service.js';
import { ProviderProxyService } from './provider-proxy.service.js';
import { UpstreamAuthService } from './upstream-auth.service.js';

const OPENCODE_GO_BASE_URL = DEFAULT_OPENCODE_GO_INFERENCE_BASE;

function mockConfigService(): ConfigService {
  return {
    get: (key: string) => (key === 'OPENCODE_GO_API_KEY' ? 'platform-key' : undefined),
    getOrThrow: (key: string) => {
      if (key !== pontConfigKey) {
        throw new Error('unexpected key');
      }
      return {
        upstreamBaseUrl: OPENCODE_GO_BASE_URL,
        opencodeZenBaseUrl: 'https://opencode.ai/zen/v1',
        platformApiKey: 'platform-key',
        dbPath: ':memory:',
        userAgent: 'pont/0.1.0',
        port: 9880,
        webuiOrigin: 'http://127.0.0.1:9881',
        modelCatalogTtlMs: 300_000,
        modelCatalogTimeoutMs: 5_000,
      };
    },
  } as unknown as ConfigService;
}

function mockRequest(body: string, headers: Record<string, string> = {}): Request {
  const stream = Readable.from([Buffer.from(body)]);
  const req = stream as Request;
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json', ...headers };
  req.originalUrl = '/api/v1/chat/completions';
  return req;
}

function mockResponse(): Response & { headers: Record<string, string | number>; body: Buffer } {
  const res = new EventEmitter() as Response & {
    headers: Record<string, string | number>;
    body: Buffer;
    statusCode: number;
  };
  res.headers = {};
  res.body = Buffer.alloc(0);
  res.statusCode = 200;
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.setHeader = (name: string, value: string | number) => {
    res.headers[name.toLowerCase()] = value;
    return res;
  };
  res.write = (chunk: Buffer) => {
    res.body = Buffer.concat([res.body, Buffer.from(chunk)]);
    return true;
  };
  res.end = ((chunk?: string) => {
    if (chunk) {
      res.body = Buffer.concat([res.body, Buffer.from(chunk)]);
    }
    res.emit('finish');
    return res;
  }) as typeof res.end;
  return res;
}

function goEntry(
  id: string,
  recommended: string,
  api: Record<string, { base_url: string }>,
  extra: Record<string, unknown> = {},
): CatalogModel {
  return {
    providerId: 'opencode-go',
    pontId: `ocg-${id}`,
    upstreamId: id,
    raw: { id },
    openCodeGo: { id, recommended_api: recommended, api, ...extra },
  };
}

const catalogEntries: CatalogModel[] = [
  goEntry('glm-5.4', 'chat-completions', { 'chat-completions': { base_url: `${OPENCODE_GO_BASE_URL}/openai/v1` } }),
  goEntry('qwen4-max', 'messages', { messages: { base_url: `${OPENCODE_GO_BASE_URL}/anthropic/v1` } }),
  goEntry('claude-haiku-5-5', 'messages', { messages: { base_url: `${OPENCODE_GO_BASE_URL}/anthropic/v1` } }),
  goEntry('grok-4.7', 'responses', { responses: { base_url: `${OPENCODE_GO_BASE_URL}/openai/v1` } }),
  {
    providerId: 'openrouter',
    pontId: 'or-openai-gpt-4o',
    upstreamId: 'openai/gpt-4o',
    raw: { id: 'openai/gpt-4o' },
  },
];

function fakeCatalog(entries: CatalogModel[] = catalogEntries): ModelCatalogService {
  return {
    peek: (providerId: string) => entries.filter((entry) => entry.providerId === providerId),
    findNative: async (modelId: string) => entries.find((entry) => entry.upstreamId === modelId),
    peekGoModel: (upstreamId: string | undefined) =>
      entries.find((entry) => entry.upstreamId === upstreamId)?.openCodeGo,
    pontIdFor: (providerId: 'openrouter' | 'opencode-go', upstreamId: string) =>
      encodePontModelIdFromUpstream(providerId, upstreamId, new Set()),
    models: async (providerId: string) => entries.filter((entry) => entry.providerId === providerId),
    normalized: (entry: CatalogModel) => ({ ...entry.raw, id: entry.pontId }),
  } as unknown as ModelCatalogService;
}

function createProxy(options?: {
  insert?: (input: RequestLogInput) => unknown;
  catalog?: ModelCatalogService;
  usageLimits?: UsageLimitsService;
}) {
  const insert = vi.fn(options?.insert ?? ((input: RequestLogInput) => ({ ...input, id: 1, createdAt: '' })));
  const requestLogs = { insert } as unknown as RequestLogRepository;
  const requestEvents = { publish: vi.fn() } as unknown as RequestEventsService;
  const services = { assertEnabled: vi.fn() } as unknown as ServicesService;
  const configService = mockConfigService();
  const users = { resolveUsernameFromGatewayKey: vi.fn().mockReturnValue('armin') } as never;
  const providerKeys = {
    getKey: (providerId: string) => (providerId === 'openrouter' ? 'or-key' : 'platform-key'),
    freeModelSlugs: () => new Set<string>(),
  } as unknown as ProviderKeysService;
  const upstreamAuth = new UpstreamAuthService(users, providerKeys);
  const registry = new ProviderRegistry(configService);
  const eligibleModels = new EligibleModelsService(
    new SettingsRepository(new GatewayDatabase(configService)),
    new UserModelsRepository(new GatewayDatabase(configService)),
  );
  const catalog = options?.catalog ?? fakeCatalog();
  const routing = new ModelRoutingService(catalog, registry);
  const proxy = new ProviderProxyService(
    configService,
    upstreamAuth,
    services,
    requestLogs,
    requestEvents,
    providerKeys,
    registry,
    eligibleModels,
    routing,
    catalog,
    options?.usageLimits,
  );
  return { proxy, insert, requestEvents, registry, eligibleModels };
}

async function run(
  proxy: ProviderProxyService,
  pathSuffix: 'chat/completions' | 'responses' | 'messages' | 'messages/count_tokens' | 'embeddings',
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const req = mockRequest(JSON.stringify(body), { authorization: 'Bearer pont_sk_test', ...headers });
  const res = mockResponse();
  await proxy.proxyRoutedCompletion(req, res, pathSuffix);
  return res;
}

function requestBodyOf(init: RequestInit | undefined): Record<string, unknown> {
  const raw = init?.body;
  const buffer = raw instanceof Uint8Array ? Buffer.from(raw) : Buffer.from(String(raw ?? ''));
  return JSON.parse(buffer.toString()) as Record<string, unknown>;
}

describe('ProviderProxyService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('forwards the client session header and records the completed request', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
      const headers = init?.headers as Headers;
      expect(headers.get(SESSION_HEADER)).toBe('task-abc');
      expect(headers.get('User-Agent')).toBe('pont/0.1.0');
      expect(headers.get('Authorization')).toBe('Bearer platform-key');
      return new Response('{"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy, insert, requestEvents } = createProxy();
    const res = await run(
      proxy,
      'chat/completions',
      { model: 'ocg-longcat-2.5-preview-free', messages: [{ role: 'user', content: 'Hello there' }] },
      { [SESSION_HEADER]: 'task-abc' },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
    expect(insert).toHaveBeenCalledOnce();
    const recorded = insert.mock.calls[0][0];
    expect(recorded).toMatchObject({
      title: 'Hello there',
      username: 'armin',
      providerModel: 'opencode-go/longcat-2.5-preview-free',
      path: '/api/v1/chat/completions',
      totalTokens: 5,
      status: 200,
    });
    expect(requestEvents.publish).toHaveBeenCalledOnce();
  });

  it('builds the catalog base URL from configuration for OpenCode Go', () => {
    const { registry } = createProxy();
    expect(registry.get('opencode-go').baseUrl).toBe(OPENCODE_GO_BASE_URL);
  });

  it('routes a Pont OpenRouter id to OpenRouter and adds a sticky session_id', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
      const body = requestBodyOf(init);
      expect(body.model).toBe('openai/gpt-4o');
      expect(typeof body.session_id).toBe('string');
      return new Response('{"usage":{"total_tokens":1}}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy, insert, eligibleModels } = createProxy();
    eligibleModels.setEnabled(['or-openai-gpt-4o']);
    await run(proxy, 'chat/completions', { model: 'or-openai-gpt-4o', messages: [] });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(insert.mock.calls[0][0]).toMatchObject({
      providerModel: 'openrouter/openai/gpt-4o',
      path: '/api/v1/chat/completions',
      status: 200,
    });
  });

  it('rejects a model id that no catalog lists', async () => {
    const { proxy } = createProxy();
    await expect(run(proxy, 'chat/completions', { model: 'gpt-4o', messages: [] })).rejects.toThrow(
      /Unknown model|provider prefix/,
    );
  });

  it('passes Anthropic Messages straight through to OpenRouter without translating', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://openrouter.ai/api/v1/messages');
      const headers = init?.headers as Headers;
      expect(headers.get('anthropic-version')).toBe('2023-06-01');
      const body = requestBodyOf(init) as { messages: { role: string; content: { type: string; text: string }[] }[] };
      expect(body.messages).toEqual([
        { role: 'user', content: [{ type: 'text', text: 'Hello from Claude Code' }] },
      ]);
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'openai/gpt-4o',
          content: [{ type: 'text', text: 'Hi' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 2, output_tokens: 1 },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy, eligibleModels } = createProxy();
    eligibleModels.setEnabled(['or-openai-gpt-4o']);
    const res = await run(
      proxy,
      'messages',
      {
        model: 'or-openai-gpt-4o',
        max_tokens: 64,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello from Claude Code' }] }],
      },
      { 'x-api-key': 'pont_sk_test' },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(res.body.toString())).toMatchObject({
      type: 'message',
      content: [{ type: 'text', text: 'Hi' }],
    });
  });

  it('bridges a chat client to a Messages-only OpenCode Go model using catalog routing', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://opencode.ai/inference/go/anthropic/v1/messages');
      const body = requestBodyOf(init);
      expect(body.model).toBe('qwen4-max');
      expect(body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }]);
      expect(body.max_tokens).toBe(64);
      return new Response(
        JSON.stringify({
          id: 'msg_2',
          type: 'message',
          role: 'assistant',
          model: 'qwen4-max',
          content: [{ type: 'text', text: 'Hi there' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 2, output_tokens: 2 },
        }),
        { status: 200, headers: { 'x-opencode-log-id': 'log-1' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy } = createProxy();
    const res = await run(proxy, 'chat/completions', {
      model: 'ocg-qwen4-max',
      max_tokens: 64,
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-opencode-log-id']).toBe('log-1');
    expect(JSON.parse(res.body.toString())).toMatchObject({
      object: 'chat.completion',
      choices: [{ message: { role: 'assistant', content: 'Hi there' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
    });
  });

  it('bridges a chat client to a Responses-only OpenCode Go model', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://opencode.ai/inference/go/openai/v1/responses');
      const body = requestBodyOf(init) as { input: { type: string; content: unknown[] }[] };
      expect(body.input[0]).toEqual({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Hello' }],
      });
      return new Response(
        JSON.stringify({
          id: 'resp_1',
          model: 'grok-4.7',
          status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] }],
          usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy } = createProxy();
    const res = await run(proxy, 'chat/completions', {
      model: 'ocg-grok-4.7',
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(JSON.parse(res.body.toString())).toMatchObject({
      object: 'chat.completion',
      choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }],
    });
  });

  it('translates upstream errors into the client skin on bridged paths', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { message: 'slow down', type: 'rate_limit' } }), { status: 429 })),
    );

    const { proxy } = createProxy();
    const res = await run(proxy, 'chat/completions', {
      model: 'ocg-qwen4-max',
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(res.statusCode).toBe(429);
    expect(JSON.parse(res.body.toString())).toEqual({
      error: { code: 429, message: 'slow down', metadata: { error_type: 'rate_limit_exceeded' } },
    });
  });

  it('translates upstream errors into the Anthropic envelope on /messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 })),
    );

    const { proxy } = createProxy();
    const res = await run(proxy, 'messages', {
      model: 'ocg-glm-5.4',
      max_tokens: 8,
      messages: [{ role: 'user', content: 'Hello' }],
    });

    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body.toString())).toMatchObject({
      type: 'error',
      error: { type: 'authentication_error', message: 'bad key', error_type: 'authentication' },
    });
  });

  it("forwards the client's user agent so OpenCode Go can identify the agent", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Headers).get('User-Agent')).toBe('claude-cli/2.1.0 (external, cli)');
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy } = createProxy();
    await run(
      proxy,
      'chat/completions',
      { model: 'ocg-glm-5.4', messages: [{ role: 'user', content: 'hi' }] },
      { 'user-agent': 'claude-cli/2.1.0 (external, cli)' },
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('preserves Codex session_id without shadowing it with x-opencode-session', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Headers;
      expect(headers.get('session_id')).toBe('codex-session-1');
      expect(headers.get(SESSION_HEADER)).toBeNull();
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy } = createProxy();
    await run(
      proxy,
      'chat/completions',
      { model: 'ocg-glm-5.4', messages: [{ role: 'user', content: 'hi' }] },
      { session_id: 'codex-session-1' },
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('derives a stable session id per conversation and echoes it back', async () => {
    const sessions: Array<string | null> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sessions.push((init?.headers as Headers).get(SESSION_HEADER));
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy } = createProxy();
    const body = { model: 'ocg-glm-5.4', messages: [{ role: 'user', content: 'same conversation' }] };
    const first = await run(proxy, 'chat/completions', body);
    const second = await run(proxy, 'chat/completions', body);

    expect(sessions[0]).toBe(sessions[1]);
    expect(sessions[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.headers[SESSION_HEADER]).toBe(sessions[0]);
    expect(second.headers[SESSION_HEADER]).toBe(sessions[0]);
  });

  it('keeps a client-provided OpenRouter session_id', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(requestBodyOf(init).session_id).toBe('client-session');
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy, eligibleModels } = createProxy();
    eligibleModels.setEnabled(['or-openai-gpt-4o']);
    await run(proxy, 'chat/completions', {
      model: 'or-openai-gpt-4o',
      session_id: 'client-session',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('forwards OpenRouter app attribution headers', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Headers;
      expect(headers.get('HTTP-Referer')).toBe('https://app.example');
      expect(headers.get('X-OpenRouter-Title')).toBe('My App');
      expect(headers.get('X-OpenRouter-Categories')).toBe('cli-agent');
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { proxy, eligibleModels } = createProxy();
    eligibleModels.setEnabled(['or-openai-gpt-4o']);
    await run(
      proxy,
      'chat/completions',
      { model: 'or-openai-gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
      {
        'http-referer': 'https://app.example',
        'x-openrouter-title': 'My App',
        'x-openrouter-categories': 'cli-agent',
      },
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('rejects OpenRouter models until an admin enables them', async () => {
    const { proxy } = createProxy();
    await expect(
      run(proxy, 'chat/completions', { model: 'or-openai-gpt-4o', messages: [] }),
    ).rejects.toThrow(/not allowed for this user|not eligible/);
  });

  it('serves the merged catalog in the OpenRouter models format with query filters', async () => {
    const { proxy, eligibleModels } = createProxy();
    eligibleModels.setEnabled(catalogEntries.map((entry) => entry.pontId));
    const req = mockRequest('', { authorization: 'Bearer pont_sk_test' });
    req.method = 'GET';
    req.query = { q: 'qwen' } as never;
    const res = mockResponse();
    await proxy.proxyUnifiedModels(req, res);

    const payload = JSON.parse(res.body.toString()) as { object: string; data: { id: string }[]; total_count: number };
    expect(payload.object).toBe('list');
    expect(payload.data.map((model) => model.id)).toEqual(['ocg-qwen4-max']);
    expect(payload.total_count).toBe(1);
  });

  it('serves the merged catalog without authentication using the gateway allowlist', async () => {
    const { proxy, eligibleModels } = createProxy();
    eligibleModels.setEnabled(['ocg-qwen4-max', 'or-openai-gpt-4o']);
    const req = mockRequest('');
    req.method = 'GET';
    req.query = {} as never;
    const res = mockResponse();
    await proxy.proxyUnifiedModels(req, res);

    const payload = JSON.parse(res.body.toString()) as { data: { id: string }[]; total_count: number };
    expect(payload.data.map((model) => model.id).sort()).toEqual(['ocg-qwen4-max', 'or-openai-gpt-4o']);
    expect(payload.total_count).toBe(2);
  });

  it('rejects an invalid key on the public models catalog instead of treating it as anonymous', async () => {
    const { proxy, eligibleModels } = createProxy();
    eligibleModels.setEnabled(catalogEntries.map((entry) => entry.pontId));
    const req = mockRequest('', { authorization: 'Bearer sk-invalid' });
    req.method = 'GET';
    req.query = {} as never;
    await expect(proxy.proxyUnifiedModels(req, mockResponse())).rejects.toThrow(/Invalid Pont API key/);
  });

  it('reports the merged catalog count', async () => {
    const { proxy, eligibleModels } = createProxy();
    eligibleModels.setEnabled(catalogEntries.map((entry) => entry.pontId));
    const req = mockRequest('', { authorization: 'Bearer pont_sk_test' });
    req.method = 'GET';
    req.query = {} as never;
    const res = mockResponse();
    await proxy.proxyUnifiedModelsCount(req, res);
    expect(JSON.parse(res.body.toString())).toEqual({ data: { count: catalogEntries.length } });
  });

  it('rejects requests once a usage limit is reached, before calling upstream', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const database = new GatewayDatabase(mockConfigService());
    const limitsRepo = new UsageLimitsRepository(database);
    limitsRepo.setUserLimits('armin', { ...UNLIMITED_USAGE_LIMITS, maxRequests: 0 });
    const usageLimits = new UsageLimitsService(limitsRepo, {
      findByUsername: () => ({ username: 'armin' }),
    } as never, { findById: () => undefined } as never);

    const { proxy } = createProxy({ usageLimits });
    await expect(
      run(proxy, 'chat/completions', { model: 'ocg-glm-5.4', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toThrow(/Usage limit exceeded.*requests 0 \/ 0/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks image-processing requests at a zero cap but lets text through', async () => {
    const fetchMock = vi.fn(async () => new Response('{"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const database = new GatewayDatabase(mockConfigService());
    const limitsRepo = new UsageLimitsRepository(database);
    limitsRepo.setUserLimits('armin', { ...UNLIMITED_USAGE_LIMITS, maxImageProcessingRequests: 0 });
    const usageLimits = new UsageLimitsService(limitsRepo, {
      findByUsername: () => ({ username: 'armin' }),
    } as never, { findById: () => undefined } as never);

    const { proxy, insert } = createProxy({ usageLimits });
    await expect(
      run(proxy, 'chat/completions', {
        model: 'ocg-glm-5.4',
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/y.png' } }] }],
      }),
    ).rejects.toThrow(/image processing requests 0 \/ 0/);
    expect(fetchMock).not.toHaveBeenCalled();

    await run(proxy, 'chat/completions', { model: 'ocg-glm-5.4', messages: [{ role: 'user', content: 'hi' }] });
    expect(insert).toHaveBeenCalledOnce();
    expect(insert.mock.calls[0][0]).toMatchObject({ imageProcessing: false, imageGeneration: false });
  });
});
