/**
 * Client-side implementation of OpenRouter's `GET /api/v1/models` query language
 * (https://openrouter.ai/docs/api_reference/models) over the merged ThemisGate catalog.
 * Filters OpenRouter documents but ThemisGate cannot evaluate (intelligence indexes, latency,
 * throughput, endpoints, zdr, region) are ignored rather than rejected.
 */

export interface ModelListQuery {
  q?: string;
  outputModalities: string[];
  inputModalities: string[];
  supportedParameters: string[];
  context?: number;
  minPrice?: number;
  maxPrice?: number;
  modelAuthors: string[];
  sort?: string;
  limit: number;
  offset: number;
}

const MAX_LIMIT = 1000;

function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string');
    return first;
  }
  return undefined;
}

function listValue(value: unknown): string[] {
  const raw = stringValue(value);
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function numberValue(value: unknown): number | undefined {
  const raw = stringValue(value);
  if (raw === undefined || !raw.trim()) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function integerValue(value: unknown): number | undefined {
  const parsed = numberValue(value);
  return parsed === undefined ? undefined : Math.trunc(parsed);
}

export function parseModelListQuery(raw: Record<string, unknown>): ModelListQuery {
  const outputModalities = listValue(raw.output_modalities);
  const limit = integerValue(raw.limit);
  const offset = integerValue(raw.offset);
  return {
    q: stringValue(raw.q)?.trim() || undefined,
    outputModalities: outputModalities.length > 0 ? outputModalities : ['text'],
    inputModalities: listValue(raw.input_modalities),
    supportedParameters: listValue(raw.supported_parameters),
    context: integerValue(raw.context),
    minPrice: numberValue(raw.min_price),
    maxPrice: numberValue(raw.max_price),
    modelAuthors: listValue(raw.model_authors),
    sort: stringValue(raw.sort)?.trim() || undefined,
    limit: limit === undefined ? MAX_LIMIT : Math.min(Math.max(limit, 1), MAX_LIMIT),
    offset: offset === undefined ? 0 : Math.max(offset, 0),
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function architecture(model: Record<string, unknown>): { input: string[]; output: string[] } {
  const arch = record(model.architecture);
  const input = strings(arch?.input_modalities);
  const output = strings(arch?.output_modalities);
  // Absent metadata is treated as a text model, matching OpenRouter's text default.
  return { input: input.length > 0 ? input : ['text'], output: output.length > 0 ? output : ['text'] };
}

function promptPricePerMillion(model: Record<string, unknown>): number {
  const pricing = record(model.pricing);
  const value = Number(pricing?.prompt ?? 0);
  return Number.isFinite(value) ? value * 1_000_000 : 0;
}

function haystack(model: Record<string, unknown>): string {
  return [model.id, model.name, model.description, model.canonical_slug, model.canonical_id, model.family]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
}

function matches(model: Record<string, unknown>, query: ModelListQuery): boolean {
  const arch = architecture(model);
  if (!query.outputModalities.includes('all')) {
    if (!query.outputModalities.some((modality) => arch.output.includes(modality))) {
      return false;
    }
  }
  if (query.inputModalities.length > 0 && query.inputModalities.some((modality) => !arch.input.includes(modality))) {
    return false;
  }
  if (query.supportedParameters.length > 0) {
    const supported = strings(model.supported_parameters);
    if (query.supportedParameters.some((parameter) => !supported.includes(parameter))) {
      return false;
    }
  }
  if (query.context !== undefined) {
    const context = typeof model.context_length === 'number' ? model.context_length : 0;
    if (context < query.context) {
      return false;
    }
  }
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    const price = promptPricePerMillion(model);
    if (query.minPrice !== undefined && price < query.minPrice) {
      return false;
    }
    if (query.maxPrice !== undefined && price > query.maxPrice) {
      return false;
    }
  }
  if (query.modelAuthors.length > 0) {
    const text = haystack(model);
    if (!query.modelAuthors.some((author) => text.includes(author))) {
      return false;
    }
  }
  if (query.q) {
    const needle = query.q.toLowerCase();
    if (!haystack(model).includes(needle)) {
      return false;
    }
  }
  return true;
}

function sorted(models: Record<string, unknown>[], sort: string | undefined): Record<string, unknown>[] {
  const copy = [...models];
  switch (sort) {
    case 'pricing-low-to-high':
      return copy.sort((a, b) => promptPricePerMillion(a) - promptPricePerMillion(b));
    case 'pricing-high-to-low':
      return copy.sort((a, b) => promptPricePerMillion(b) - promptPricePerMillion(a));
    case 'context-high-to-low':
      return copy.sort(
        (a, b) => (Number(b.context_length) || 0) - (Number(a.context_length) || 0),
      );
    case 'newest':
      return copy.sort((a, b) => (Number(b.created) || 0) - (Number(a.created) || 0));
    default:
      return copy;
  }
}

/** Applies OpenRouter's filters, sorting, and pagination to a merged model list. */
export function filterModels(
  models: Record<string, unknown>[],
  query: ModelListQuery,
): { models: Record<string, unknown>[]; total: number } {
  const matched = sorted(models.filter((model) => matches(model, query)), query.sort);
  return {
    models: matched.slice(query.offset, query.offset + query.limit),
    total: matched.length,
  };
}
