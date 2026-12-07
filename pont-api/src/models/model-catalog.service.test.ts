import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pontConfigKey } from '../config/pont.config.js';
import type { ProviderDefinition } from '../providers/provider-definitions.js';
import type { ProviderRegistry } from '../providers/provider-registry.service.js';
import type { ProviderKeysService } from '../settings/provider-keys.service.js';
import { normalizeGoModel, ModelCatalogService } from './model-catalog.service.js';

const OPENROUTER: ProviderDefinition = {
  id: 'openrouter',
  label: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  envVar: 'OPENROUTER_API_KEY',
  auth: { bearer: true, xApiKey: false },
  defaultHeaders: {},
  bridgesClaudeToChat: false,
};

const OPENCODE_GO: ProviderDefinition = {
  id: 'opencode-go',
  label: 'OpenCode Go',
  baseUrl: 'https://opencode.ai/inference/go',
  envVar: 'OPENCODE_GO_API_KEY',
  auth: { bearer: true, xApiKey: true },
  defaultHeaders: {},
  bridgesClaudeToChat: true,
};

const OPENROUTER_MODELS = {
  data: [
    { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5', pricing: { prompt: '0.000003' } },
    { id: 'z-ai/glm-5.3', name: 'GLM 5.3', pricing: { prompt: '0.0000014' } },
    { id: 'arcee-ai/trinity-large', name: 'Trinity', pricing: { prompt: '0.0000002' } },
    { id: '01-ai/yi-large', name: 'Yi', pricing: { prompt: '0.0000003' } },
    { id: 'deepseek/deepseek-chat-v4:free', name: 'DeepSeek V4 (free)', pricing: { prompt: '0' } },
  ],
};

const GO_MODEL = {
  id: 'deepseek-v4.1-flash',
  object: 'model',
  created: 1796668356,
  owned_by: 'opencode',
  name: 'DeepSeek V4.1 Flash 1017',
  type: 'chat',
  canonical_id: 'deepseek/deepseek-v4.1-flash-1017',
  modalities: { input: ['text', 'image/png', 'application/pdf'], output: ['text'] },
  capabilities: {
    tools: { supported: true, choice: ['auto', 'required'] },
    reasoning: { supported: true, effort: ['low', 'high'] },
    structured_output: true,
    temperature: false,
    top_p: true,
    top_k: true,
  },
  limit: { context: 1000000, output: 384000 },
  cost: { text: { input: { price: 0.15, cache: { read: 0.003 } }, output: { price: 0.6 } } },
  api: {
    'chat-completions': {
      base_url: 'https://opencode.ai/inference/go/openai/v1',
      compatibility: { reasoning_field: 'reasoning_content' },
    },
  },
  recommended_api: 'chat-completions',
};

const GO_MESSAGES_MODEL = {
  id: 'claude-haiku-5-5',
  name: 'Claude Haiku 5.5',
  modalities: { input: ['text', 'image/png'], output: ['text'] },
  capabilities: { tools: { supported: true, choice: ['auto', 'required'] }, temperature: true, top_p: true, top_k: true },
  limit: { context: 1000000, output: 128000 },
  cost: { text: { input: { price: 0.1, cache: { read: 0.01, write: 0.125 } }, output: { price: 0.5 } } },
  api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' } },
  recommended_api: 'messages',
};

function createService(options?: { ttlMs?: number; freeSlugs?: string[]; key?: string }) {
  const registry = {
    list: () => [OPENROUTER, OPENCODE_GO],
    get: (id: string) => (id === 'openrouter' ? OPENROUTER : OPENCODE_GO),
  } as unknown as ProviderRegistry;
  const providerKeys = {
    getKey: () => options?.key,
    freeModelSlugs: () => new Set(options?.freeSlugs ?? []),
  } as unknown as ProviderKeysService;
  const configService = {
    get: (key: string) =>
      key === pontConfigKey
        ? {
            userAgent: 'pont/0.1.0',
            modelCatalogTtlMs: options?.ttlMs ?? 300_000,
            modelCatalogTimeoutMs: 5_000,
          }
        : undefined,
  } as unknown as ConfigService;
  return new ModelCatalogService(registry, providerKeys, configService);
}

function stubCatalogFetch(): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (url: string) => {
    if (url === 'https://openrouter.ai/api/v1/models') {
      return new Response(JSON.stringify(OPENROUTER_MODELS), { status: 200 });
    }
    if (url === 'https://opencode.ai/inference/go/v1/models') {
      return new Response(JSON.stringify({ object: 'list', data: [GO_MODEL, GO_MESSAGES_MODEL] }), { status: 200 });
    }
    throw new Error(`unexpected url ${url}`);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

describe('ModelCatalogService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('lists OpenRouter models with exact Pont ids for hyphenated vendors', async () => {
    stubCatalogFetch();
    const service = createService();
    const models = await service.models('openrouter');

    expect(models.map((model) => [model.upstreamId, model.pontId])).toEqual([
      ['anthropic/claude-sonnet-4.5', 'openrouter-anthropic-claude-sonnet-4.5'],
      ['z-ai/glm-5.3', 'openrouter-z-ai-glm-5.3'],
      ['arcee-ai/trinity-large', 'openrouter-arcee-ai-trinity-large'],
      ['01-ai/yi-large', 'openrouter-01-ai-yi-large'],
      ['deepseek/deepseek-chat-v4:free', 'openrouter-deepseek-deepseek-chat-v4-free'],
    ]);
  });

  it('normalizes OpenCode Go entries to the OpenRouter model schema', async () => {
    stubCatalogFetch();
    const service = createService();
    const [model] = await service.models('opencode-go');
    const normalized = service.normalized(model);

    expect(normalized).toMatchObject({
      id: 'opencode-deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash 1017',
      context_length: 1000000,
      architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
      pricing: {
        prompt: '0.00000015',
        completion: '0.0000006',
        input_cache_read: '0.000000003',
      },
      top_provider: { context_length: 1000000, max_completion_tokens: 384000, is_moderated: false },
    });
    expect(normalized.supported_parameters).toEqual(
      expect.arrayContaining(['tools', 'tool_choice', 'reasoning', 'response_format', 'top_p', 'top_k']),
    );
    expect(normalized.supported_parameters).not.toContain('temperature');
  });

  it('keeps prices as decimal strings instead of exponent notation', () => {
    expect(normalizeGoModel(GO_MODEL as never, 'x').pricing).toMatchObject({
      prompt: '0.00000015',
      completion: '0.0000006',
    });
  });

  it('caches the catalog and only refetches when invalidated', async () => {
    const fetchMock = stubCatalogFetch();
    const service = createService();
    await service.models('opencode-go');
    await service.models('opencode-go');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    service.invalidate('opencode-go');
    await service.models('opencode-go');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('serves stale models when a refresh fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T00:00:00Z'));
    const fetchMock = stubCatalogFetch();
    const service = createService({ ttlMs: 1_000 });
    const first = await service.models('opencode-go');
    expect(first).toHaveLength(2);

    vi.setSystemTime(new Date('2026-12-07T00:01:00Z'));
    fetchMock.mockRejectedValue(new Error('network down'));
    const stale = await service.models('opencode-go');
    expect(stale.map((model) => model.upstreamId)).toEqual(['deepseek-v4.1-flash', 'claude-haiku-5-5']);
  });

  it('resolves native upstream ids for both providers', async () => {
    stubCatalogFetch();
    const service = createService();

    expect((await service.findNative('z-ai/glm-5.3'))?.providerId).toBe('openrouter');
    expect((await service.findNative('deepseek/deepseek-chat-v4:free'))?.pontId).toBe(
      'openrouter-deepseek-deepseek-chat-v4-free',
    );
    expect((await service.findNative('deepseek-v4.1-flash'))?.providerId).toBe('opencode-go');
    expect((await service.findNative('claude-haiku-5-5'))?.pontId).toBe('opencode-claude-haiku-5-5');
    expect(await service.findNative('unknown/model')).toBeUndefined();
  });

  it('exposes OpenCode Go routing metadata from the cache', async () => {
    stubCatalogFetch();
    const service = createService();
    await service.models('opencode-go');

    const entry = service.peekGoModel('claude-haiku-5-5');
    expect(entry?.recommended_api).toBe('messages');
    expect(service.pontIdFor('opencode-go', 'claude-haiku-5-5')).toBe('opencode-claude-haiku-5-5');
  });

  it('honours configured free model slugs when encoding ids', async () => {
    stubCatalogFetch();
    const service = createService({ freeSlugs: ['deepseek-v4.1-flash'] });
    const models = await service.models('opencode-go');
    expect(models.map((model) => model.pontId)).toEqual([
      'opencode-deepseek-v4.1-flash-free',
      'opencode-claude-haiku-5-5',
    ]);
  });

  it('reads public catalogs anonymously and retries with a key only on 401', async () => {
    const attempts: Headers[] = [];
    const mock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== 'https://opencode.ai/inference/go/v1/models') {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      attempts.push(init?.headers as Headers);
      if (attempts.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'invalid key' } }), { status: 401 });
      }
      return new Response(JSON.stringify({ data: [GO_MODEL] }), { status: 200 });
    });
    vi.stubGlobal('fetch', mock);
    const service = createService({ key: 'stored-key' });
    const models = await service.models('opencode-go');

    expect(models.map((model) => model.upstreamId)).toEqual(['deepseek-v4.1-flash']);
    expect(attempts[0].get('Authorization')).toBeNull();
    expect(attempts[1].get('Authorization')).toBe('Bearer stored-key');
  });
});
