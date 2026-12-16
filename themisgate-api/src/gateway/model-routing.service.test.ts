import { describe, expect, it } from 'vitest';

import { ModelCatalogService, type CatalogModel } from '../models/model-catalog.service.js';
import { encodeThemisGateModelIdFromUpstream } from '../models/themisgate-model-id.js';
import { type ProviderDefinition } from '../providers/provider-definitions.js';
import type { ProviderRegistry } from '../providers/provider-registry.service.js';
import { ModelRoutingService } from './model-routing.service.js';

const providers = {
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    envVar: 'OPENROUTER_API_KEY',
    auth: { bearer: true, xApiKey: false },
    defaultHeaders: {},
    bridgesClaudeToChat: false,
  },
  'opencode-go': {
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/inference/go',
    envVar: 'OPENCODE_GO_API_KEY',
    auth: { bearer: true, xApiKey: true },
    defaultHeaders: {},
    bridgesClaudeToChat: true,
  },
} as const satisfies Record<string, ProviderDefinition>;

const openRouterCatalog: CatalogModel[] = [
  {
    providerId: 'openrouter',
    themisgateId: 'or-z-ai-glm-5.3',
    upstreamId: 'z-ai/glm-5.3',
    raw: {},
  },
  {
    providerId: 'openrouter',
    themisgateId: 'or-arcee-ai-trinity-large',
    upstreamId: 'arcee-ai/trinity-large',
    raw: {},
  },
];

const goCatalog: CatalogModel[] = [
  {
    providerId: 'opencode-go',
    themisgateId: 'ocg-claude-haiku-5-5',
    upstreamId: 'claude-haiku-5-5',
    raw: {},
    openCodeGo: {
      id: 'claude-haiku-5-5',
      recommended_api: 'messages',
      api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' } },
    },
  },
];

function createRouting(options?: { cold?: boolean }) {
  const catalog = {
    peek: (providerId: string) =>
      options?.cold ? [] : providerId === 'openrouter' ? openRouterCatalog : goCatalog,
    findNative: async (modelId: string) => {
      if (options?.cold) {
        return undefined;
      }
      const all = [...openRouterCatalog, ...goCatalog];
      return all.find((model) => model.upstreamId === modelId);
    },
    themisgateIdFor: (providerId: 'openrouter' | 'opencode-go', upstreamId: string) =>
      encodeThemisGateModelIdFromUpstream(providerId, upstreamId, new Set()),
    peekGoModel: (upstreamId: string | undefined) =>
      options?.cold ? undefined : goCatalog.find((model) => model.upstreamId === upstreamId)?.openCodeGo,
  } as unknown as ModelCatalogService;
  const registry = {
    get: (id: string) => providers[id as keyof typeof providers],
  } as unknown as ProviderRegistry;
  return new ModelRoutingService(catalog, registry);
}

describe('ModelRoutingService', () => {
  it('routes ThemisGate-prefixed OpenRouter ids through the hyphen/vendor heuristic', async () => {
    const resolved = await createRouting().resolve('or-anthropic-claude-sonnet-4.5');
    expect(resolved).toMatchObject({
      upstreamModelId: 'anthropic/claude-sonnet-4.5',
      provider: { id: 'openrouter' },
    });
  });

  it('uses the catalog for exact ids the heuristic cannot reverse', async () => {
    const resolved = await createRouting().resolve('or-arcee-ai-trinity-large');
    expect(resolved.upstreamModelId).toBe('arcee-ai/trinity-large');
    expect(resolved.catalogEntry?.themisgateId).toBe('or-arcee-ai-trinity-large');
  });

  it('still falls back to the heuristic when the catalog is cold', async () => {
    const resolved = await createRouting({ cold: true }).resolve('or-z-ai-glm-5.3');
    expect(resolved.upstreamModelId).toBe('z/ai-glm-5.3');
  });

  it('routes ThemisGate-prefixed OpenCode Go ids and attaches catalog metadata', async () => {
    const resolved = await createRouting().resolve('ocg-claude-haiku-5-5');
    expect(resolved).toMatchObject({
      provider: { id: 'opencode-go' },
      upstreamModelId: 'claude-haiku-5-5',
      themisgateModelId: 'ocg-claude-haiku-5-5',
    });
    expect(resolved.openCodeGo?.recommended_api).toBe('messages');
  });

  it('keeps free-tier ids in the parsed form and maps them upstream', async () => {
    const resolved = await createRouting().resolve('or-deepseek-deepseek-chat-v4-free');
    expect(resolved.upstreamModelId).toBe('deepseek/deepseek-chat-v4:free');
    expect(resolved.themisgateModelId).toBe('or-deepseek-deepseek-chat-v4-free');
  });

  it('rejects the retired opencodego prefix', async () => {
    await expect(createRouting().resolve('opencodego-kimi-k3')).rejects.toThrow(/Unknown model/);
  });

  it('accepts native OpenRouter ids', async () => {
    const resolved = await createRouting().resolve('z-ai/glm-5.3');
    expect(resolved).toMatchObject({
      provider: { id: 'openrouter' },
      upstreamModelId: 'z-ai/glm-5.3',
      themisgateModelId: 'or-z-ai-glm-5.3',
    });
  });

  it('accepts native OpenCode Go ids', async () => {
    const resolved = await createRouting().resolve('claude-haiku-5-5');
    expect(resolved).toMatchObject({
      provider: { id: 'opencode-go' },
      upstreamModelId: 'claude-haiku-5-5',
      themisgateModelId: 'ocg-claude-haiku-5-5',
    });
  });

  it('routes unlisted native OpenRouter ids by their author/slug shape', async () => {
    const resolved = await createRouting().resolve('brand-new-vendor/model-x:online');
    expect(resolved.provider.id).toBe('openrouter');
    expect(resolved.upstreamModelId).toBe('brand-new-vendor/model-x:online');
  });

  it('rejects unlisted bare ids once the OpenCode Go catalog is loaded', async () => {
    await expect(createRouting().resolve('brand-new-go-model-free')).rejects.toThrow(/Unknown model/);
  });

  it('passes bare ids through when the OpenCode Go catalog is unavailable', async () => {
    const resolved = await createRouting({ cold: true }).resolve('brand-new-go-model-free');
    expect(resolved.provider.id).toBe('opencode-go');
    expect(resolved.upstreamModelId).toBe('brand-new-go-model-free');
    expect(resolved.themisgateModelId).toBe('ocg-brand-new-go-model-free');
  });

  it('rejects a missing model with guidance for both id styles', async () => {
    await expect(createRouting().resolve(undefined)).rejects.toThrow(/"model" is required/);
    await expect(createRouting().resolve('   ')).rejects.toThrow(/or-anthropic/);
  });
});
