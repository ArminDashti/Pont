import { describe, expect, it } from 'vitest';

import {
  encodeThemisGateModelId,
  encodeThemisGateModelIdFromUpstream,
  parseThemisGateModelId,
  resolveUpstreamModelId,
} from './themisgate-model-id.js';

describe('themisgate-model-id', () => {
  it('parses ocg examples', () => {
    expect(parseThemisGateModelId('ocg-deepseek-4-1-2609-free')).toEqual({
      themisgatePrefix: 'ocg',
      providerId: 'opencode-go',
      upstreamSlug: 'deepseek-4-1-2609',
      freeTier: true,
    });
    expect(parseThemisGateModelId('ocg-deepseek-4-1-free')).toEqual({
      themisgatePrefix: 'ocg',
      providerId: 'opencode-go',
      upstreamSlug: 'deepseek-4-1',
      freeTier: true,
    });
  });

  it('rejects the retired opencode/openrouter prefixes', () => {
    expect(parseThemisGateModelId('opencode-deepseek-4-1')).toBeUndefined();
    expect(parseThemisGateModelId('opencodego-deepseek-4-1')).toBeUndefined();
    expect(parseThemisGateModelId('openrouter-anthropic-claude-3.5-sonnet')).toBeUndefined();
  });

  it('resolves upstream slug for completions', () => {
    expect(resolveUpstreamModelId('or-anthropic-claude-3.5-sonnet')).toBe('anthropic/claude-3.5-sonnet');
    expect(resolveUpstreamModelId('or-anthropic/claude-3.5-sonnet')).toBe('anthropic/claude-3.5-sonnet');
    expect(resolveUpstreamModelId('plain-upstream-id')).toBe('plain-upstream-id');
  });

  it('normalizes OpenRouter upstream ids for ThemisGate', () => {
    expect(encodeThemisGateModelId('openrouter', '~anthropic/claude-fable-latest')).toBe('or-anthropic-claude-fable-latest');
    expect(encodeThemisGateModelId('openrouter', 'cohere/command-a')).toBe('or-cohere-command-a');
  });

  it('maps OpenRouter :free variants to ThemisGate -free ids', () => {
    expect(encodeThemisGateModelIdFromUpstream('openrouter', 'liquid/lfm-2.5-2.6b:free', new Set())).toBe(
      'or-liquid-lfm-2.5-2.6b-free',
    );
    expect(resolveUpstreamModelId('or-liquid-lfm-2.5-2.6b-free')).toBe('liquid/lfm-2.5-2.6b:free');
  });

  it('round-trips OpenCode Go free model slugs', () => {
    expect(resolveUpstreamModelId('ocg-longcat-2.5-preview-free')).toBe('longcat-2.5-preview-free');
    expect(resolveUpstreamModelId('ocg-iceman-contributor-free')).toBe('iceman-contributor-free');
  });

  it('encodes themisgate ids', () => {
    expect(encodeThemisGateModelId('opencode-go', 'glm-5', { freeTier: true })).toBe('ocg-glm-5-free');
    expect(encodeThemisGateModelId('openrouter', 'gpt-4o')).toBe('or-gpt-4o');
    expect(encodeThemisGateModelId('openai', 'gpt-4o-mini')).toBe('openai-gpt-4o-mini');
    expect(parseThemisGateModelId('opencodezen-claude-sonnet')?.providerId).toBe('opencode-zen');
    expect(resolveUpstreamModelId('openai-gpt-4o-mini')).toBe('gpt-4o-mini');
  });
});
