import { describe, expect, it } from 'vitest';

import {
  encodeVersoGateModelId,
  encodeVersoGateModelIdFromUpstream,
  parseVersoGateModelId,
  resolveUpstreamModelId,
} from './versogate-model-id.js';

describe('versogate-model-id', () => {
  it('parses ocg examples', () => {
    expect(parseVersoGateModelId('ocg-deepseek-4-1-2609-free')).toEqual({
      versogatePrefix: 'ocg',
      providerId: 'opencode-go',
      upstreamSlug: 'deepseek-4-1-2609',
      freeTier: true,
    });
    expect(parseVersoGateModelId('ocg-deepseek-4-1-free')).toEqual({
      versogatePrefix: 'ocg',
      providerId: 'opencode-go',
      upstreamSlug: 'deepseek-4-1',
      freeTier: true,
    });
  });

  it('rejects the retired opencode/openrouter prefixes', () => {
    expect(parseVersoGateModelId('opencode-deepseek-4-1')).toBeUndefined();
    expect(parseVersoGateModelId('opencodego-deepseek-4-1')).toBeUndefined();
    expect(parseVersoGateModelId('openrouter-anthropic-claude-3.5-sonnet')).toBeUndefined();
  });

  it('resolves upstream slug for completions', () => {
    expect(resolveUpstreamModelId('or-anthropic-claude-3.5-sonnet')).toBe('anthropic/claude-3.5-sonnet');
    expect(resolveUpstreamModelId('or-anthropic/claude-3.5-sonnet')).toBe('anthropic/claude-3.5-sonnet');
    expect(resolveUpstreamModelId('plain-upstream-id')).toBe('plain-upstream-id');
  });

  it('normalizes OpenRouter upstream ids for VersoGate', () => {
    expect(encodeVersoGateModelId('openrouter', '~anthropic/claude-fable-latest')).toBe('or-anthropic-claude-fable-latest');
    expect(encodeVersoGateModelId('openrouter', 'cohere/command-a')).toBe('or-cohere-command-a');
  });

  it('maps OpenRouter :free variants to VersoGate -free ids', () => {
    expect(encodeVersoGateModelIdFromUpstream('openrouter', 'liquid/lfm-2.5-2.6b:free', new Set())).toBe(
      'or-liquid-lfm-2.5-2.6b-free',
    );
    expect(resolveUpstreamModelId('or-liquid-lfm-2.5-2.6b-free')).toBe('liquid/lfm-2.5-2.6b:free');
  });

  it('round-trips OpenCode Go free model slugs', () => {
    expect(resolveUpstreamModelId('ocg-longcat-2.5-preview-free')).toBe('longcat-2.5-preview-free');
    expect(resolveUpstreamModelId('ocg-iceman-contributor-free')).toBe('iceman-contributor-free');
  });

  it('encodes versogate ids', () => {
    expect(encodeVersoGateModelId('opencode-go', 'glm-5', { freeTier: true })).toBe('ocg-glm-5-free');
    expect(encodeVersoGateModelId('openrouter', 'gpt-4o')).toBe('or-gpt-4o');
    expect(encodeVersoGateModelId('openai', 'gpt-4o-mini')).toBe('openai-gpt-4o-mini');
    expect(parseVersoGateModelId('opencodezen-claude-sonnet')?.providerId).toBe('opencode-zen');
    expect(resolveUpstreamModelId('openai-gpt-4o-mini')).toBe('gpt-4o-mini');
  });
});
