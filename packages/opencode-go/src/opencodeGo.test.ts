import { describe, expect, it } from 'vitest';

import {
  DEFAULT_OPENCODE_GO_INFERENCE_BASE,
  apiStyleForPath,
  apiStyleFromCatalogApiName,
  buildOpenCodeGoUpstreamUrl,
  catalogApiBaseUrl,
  catalogApiStyles,
  catalogCompatibility,
  getOpenCodeGoApiStyle,
  preferredCatalogApiStyle,
  resolveOpenCodeGoApiStyle,
  supportsApiStyle,
  type OpenCodeGoCatalogModel,
} from './opencodeGo.js';

describe('getOpenCodeGoApiStyle', () => {
  it('routes luna models to responses', () => {
    expect(getOpenCodeGoApiStyle('gpt-6-luna')).toBe('responses');
  });

  it('routes claude haiku 5.5 to messages', () => {
    expect(getOpenCodeGoApiStyle('claude-haiku-5-5')).toBe('messages');
  });

  it('routes qwen flash to messages', () => {
    expect(getOpenCodeGoApiStyle('qwen3.8-flash')).toBe('messages');
  });

  it('routes qwen3.7 plus to messages', () => {
    expect(getOpenCodeGoApiStyle('qwen3.7-plus')).toBe('messages');
  });

  it('routes qwen4 max to messages', () => {
    expect(getOpenCodeGoApiStyle('qwen4-max')).toBe('messages');
  });

  it('routes muse spark contributor models to responses', () => {
    expect(getOpenCodeGoApiStyle('muse-spark-1.3-contributor')).toBe('responses');
    expect(getOpenCodeGoApiStyle('muse-spark-1.2-contributor')).toBe('responses');
  });

  it('routes subq savant to responses', () => {
    expect(getOpenCodeGoApiStyle('subq-savant-1.4-free')).toBe('responses');
  });

  it('routes embedding models to embeddings', () => {
    expect(getOpenCodeGoApiStyle('text-embedding-3-small')).toBe('embeddings');
    expect(getOpenCodeGoApiStyle('gemini-embedding-2')).toBe('embeddings');
  });

  it('routes decision models to systemone, not google', () => {
    expect(getOpenCodeGoApiStyle('gemini-decision-1')).toBe('systemone');
    expect(getOpenCodeGoApiStyle('gpt-6-luna-decision')).toBe('systemone');
  });

  it('routes gemini-4-argon to google generateContent', () => {
    expect(getOpenCodeGoApiStyle('gemini-4-argon')).toBe('google');
  });

  it('defaults unknown slugs to chat', () => {
    expect(getOpenCodeGoApiStyle('longcat-2.5-preview-free')).toBe('chat');
  });
});

describe('catalog-driven routing', () => {
  const model: OpenCodeGoCatalogModel = {
    id: 'minimax-m4',
    recommended_api: 'chat-completions',
    api: {
      'chat-completions': {
        base_url: 'https://opencode.ai/inference/go/openai/v1',
        compatibility: { reasoning_field: 'reasoning_content' },
      },
      messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' },
    },
  };

  it('maps catalog API names to API styles', () => {
    expect(apiStyleFromCatalogApiName('chat-completions')).toBe('chat');
    expect(apiStyleFromCatalogApiName('generate-content')).toBe('google');
    expect(apiStyleFromCatalogApiName('messages')).toBe('messages');
    expect(apiStyleFromCatalogApiName('nope')).toBeUndefined();
  });

  it('reads every API style and the recommended one', () => {
    expect(catalogApiStyles(model)).toEqual(['chat', 'messages']);
    expect(preferredCatalogApiStyle(model)).toBe('chat');
    expect(resolveOpenCodeGoApiStyle('minimax-m4', model)).toBe('chat');
    expect(supportsApiStyle(model, 'messages')).toBe(true);
    expect(supportsApiStyle(model, 'responses')).toBe(false);
  });

  it('reads per-API base URLs and compatibility metadata', () => {
    expect(catalogApiBaseUrl(model, 'messages')).toBe('https://opencode.ai/inference/go/anthropic/v1');
    expect(catalogCompatibility(model, 'chat')).toEqual({ reasoning_field: 'reasoning_content' });
  });

  it('prefers the catalog recommended API over the static table', () => {
    const responsesOnly: OpenCodeGoCatalogModel = {
      id: 'brand-new-model-free',
      recommended_api: 'responses',
      api: { responses: { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
    };
    expect(getOpenCodeGoApiStyle('brand-new-model-free')).toBe('chat');
    expect(resolveOpenCodeGoApiStyle('brand-new-model-free', responsesOnly)).toBe('responses');
  });
});

describe('apiStyleForPath', () => {
  it('maps completion paths', () => {
    expect(apiStyleForPath('chat/completions')).toBe('chat');
    expect(apiStyleForPath('responses')).toBe('responses');
    expect(apiStyleForPath('messages')).toBe('messages');
    expect(apiStyleForPath('messages/count_tokens')).toBe('messages');
    expect(apiStyleForPath('embeddings')).toBe('embeddings');
    expect(apiStyleForPath('models')).toBeNull();
  });
});

describe('buildOpenCodeGoUpstreamUrl', () => {
  it('uses inference/go paths from the OpenCode Go docs', () => {
    expect(buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, { kind: 'models' })).toBe(
      'https://opencode.ai/inference/go/v1/models',
    );
    expect(
      buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, {
        kind: 'completion',
        style: 'chat',
        model: 'longcat-2.5-preview-free',
      }),
    ).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
    expect(
      buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, {
        kind: 'completion',
        style: 'messages',
        model: 'qwen3.8-flash',
      }),
    ).toBe('https://opencode.ai/inference/go/anthropic/v1/messages');
    expect(
      buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, {
        kind: 'completion',
        style: 'messages',
        model: 'qwen3.8-flash',
        countTokens: true,
      }),
    ).toBe('https://opencode.ai/inference/go/anthropic/v1/messages/count_tokens');
    expect(
      buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, {
        kind: 'completion',
        style: 'embeddings',
        model: 'text-embedding-3-small',
      }),
    ).toBe('https://opencode.ai/inference/go/openai/v1/embeddings');
    expect(
      buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, {
        kind: 'completion',
        style: 'google',
        model: 'gemini-4-argon',
      }),
    ).toBe('https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:generateContent');
  });

  it('appends catalog base URLs when provided', () => {
    expect(
      buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, {
        kind: 'completion',
        style: 'messages',
        model: 'minimax-m4',
        apiBaseUrl: 'https://opencode.ai/inference/go/anthropic/v1',
      }),
    ).toBe('https://opencode.ai/inference/go/anthropic/v1/messages');
    expect(
      buildOpenCodeGoUpstreamUrl(DEFAULT_OPENCODE_GO_INFERENCE_BASE, {
        kind: 'completion',
        style: 'chat',
        model: 'minimax-m4',
        apiBaseUrl: 'https://opencode.ai/inference/go/openai/v1/',
      }),
    ).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
  });

  it('maps legacy zen/go/v1 roots to inference/go upstream URLs', () => {
    expect(buildOpenCodeGoUpstreamUrl('https://opencode.ai/zen/go/v1', { kind: 'models' })).toBe(
      'https://opencode.ai/inference/go/v1/models',
    );
  });
});
