import { describe, expect, it } from 'vitest';

import { filterModels, parseModelListQuery } from './model-query.js';

const models = [
  {
    id: 'openrouter-anthropic-claude-sonnet-4.5',
    name: 'Claude Sonnet 4.5',
    created: 1700000001,
    context_length: 200000,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    pricing: { prompt: '0.000003' },
    supported_parameters: ['tools', 'temperature', 'reasoning'],
  },
  {
    id: 'openrouter-z-ai-glm-5.3',
    name: 'GLM 5.3',
    created: 1700000002,
    context_length: 1000000,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    pricing: { prompt: '0.0000014' },
    supported_parameters: ['tools'],
  },
  {
    id: 'opencode-text-embedding-3-small',
    name: 'Text Embedding 3 Small',
    created: 1700000003,
    context_length: 8192,
    architecture: { input_modalities: ['text'], output_modalities: ['embedding'] },
    pricing: { prompt: '0.00000002' },
    supported_parameters: ['max_tokens'],
  },
  {
    id: 'openrouter-some-image-model',
    name: 'Image Model',
    created: 1700000004,
    context_length: 4096,
    architecture: { input_modalities: ['text'], output_modalities: ['image'] },
    pricing: { prompt: '0.00004' },
    supported_parameters: [],
  },
];

describe('parseModelListQuery', () => {
  it('defaults to text output models with no pagination limit', () => {
    expect(parseModelListQuery({})).toMatchObject({
      outputModalities: ['text'],
      limit: 1000,
      offset: 0,
    });
  });

  it('parses comma-separated filters, numbers, and pagination', () => {
    expect(
      parseModelListQuery({
        q: 'glm',
        output_modalities: 'all',
        input_modalities: 'text,image',
        supported_parameters: 'tools,reasoning',
        context: '100000',
        min_price: '0.5',
        max_price: '5',
        sort: 'pricing-low-to-high',
        limit: '10',
        offset: '2',
      }),
    ).toEqual({
      q: 'glm',
      outputModalities: ['all'],
      inputModalities: ['text', 'image'],
      supportedParameters: ['tools', 'reasoning'],
      context: 100000,
      minPrice: 0.5,
      maxPrice: 5,
      modelAuthors: [],
      sort: 'pricing-low-to-high',
      limit: 10,
      offset: 2,
    });
  });

  it('clamps limits', () => {
    expect(parseModelListQuery({ limit: '0' }).limit).toBe(1);
    expect(parseModelListQuery({ limit: '100000' }).limit).toBe(1000);
    expect(parseModelListQuery({ offset: '-5' }).offset).toBe(0);
  });
});

describe('filterModels', () => {
  it('returns text-output models by default, like OpenRouter', () => {
    const result = filterModels(models, parseModelListQuery({}));
    expect(result.models.map((model) => model.id)).toEqual([
      'openrouter-anthropic-claude-sonnet-4.5',
      'openrouter-z-ai-glm-5.3',
    ]);
    expect(result.total).toBe(2);
  });

  it('returns every modality with output_modalities=all', () => {
    const result = filterModels(models, parseModelListQuery({ output_modalities: 'all' }));
    expect(result.total).toBe(4);
  });

  it('filters by required input modalities and supported parameters', () => {
    expect(
      filterModels(models, parseModelListQuery({ input_modalities: 'image' })).models.map((m) => m.id),
    ).toEqual(['openrouter-anthropic-claude-sonnet-4.5']);
    expect(
      filterModels(models, parseModelListQuery({ supported_parameters: 'tools,reasoning' })).models.map((m) => m.id),
    ).toEqual(['openrouter-anthropic-claude-sonnet-4.5']);
  });

  it('filters by context window and prompt price per million tokens', () => {
    expect(filterModels(models, parseModelListQuery({ context: '500000' })).models.map((m) => m.id)).toEqual([
      'openrouter-z-ai-glm-5.3',
    ]);
    expect(filterModels(models, parseModelListQuery({ max_price: '2' })).models.map((m) => m.id)).toEqual([
      'openrouter-z-ai-glm-5.3',
    ]);
  });

  it('searches names and ids case-insensitively', () => {
    expect(filterModels(models, parseModelListQuery({ q: 'SONNET' })).total).toBe(1);
    expect(filterModels(models, parseModelListQuery({ q: 'not-there' })).total).toBe(0);
  });

  it('sorts by price, context, and newest', () => {
    expect(
      filterModels(models, parseModelListQuery({ output_modalities: 'all', sort: 'pricing-low-to-high' })).models.map(
        (m) => m.id,
      ),
    ).toEqual([
      'opencode-text-embedding-3-small',
      'openrouter-z-ai-glm-5.3',
      'openrouter-anthropic-claude-sonnet-4.5',
      'openrouter-some-image-model',
    ]);
    expect(
      filterModels(models, parseModelListQuery({ sort: 'context-high-to-low' })).models.map((m) => m.id),
    ).toEqual(['openrouter-z-ai-glm-5.3', 'openrouter-anthropic-claude-sonnet-4.5']);
    expect(filterModels(models, parseModelListQuery({ sort: 'newest' })).models.map((m) => m.id)).toEqual([
      'openrouter-z-ai-glm-5.3',
      'openrouter-anthropic-claude-sonnet-4.5',
    ]);
  });

  it('paginates while reporting the total match count', () => {
    const result = filterModels(models, parseModelListQuery({ output_modalities: 'all', limit: '2', offset: '1' }));
    expect(result.models.map((m) => m.id)).toEqual([
      'openrouter-z-ai-glm-5.3',
      'opencode-text-embedding-3-small',
    ]);
    expect(result.total).toBe(4);
  });
});
