import { encodeThemisGateModelIdFromUpstream, parseThemisGateModelId, upstreamFreeTierFlag } from './themisgate-model-id.js';
import type { ProviderId } from '../providers/provider-definitions.js';

export type CatalogPricingFields = Pick<
  CatalogModelRow,
  'inputToken' | 'inputCacheToken' | 'outputToken' | 'outputCacheToken'
>;

export interface CatalogModelRow {
  id: string;
  providerId: ProviderId;
  owner: string;
  model: string;
  contextLength: number | null;
  free: boolean;
  inputToken: string | null;
  inputCacheToken: string | null;
  outputToken: string | null;
  outputCacheToken: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pricingFieldsFromRecord(pricing: Record<string, unknown>): CatalogPricingFields {
  return {
    inputToken: pricingString(pricing, ['prompt', 'input']),
    inputCacheToken: pricingString(pricing, [
      'input_cache_read',
      'cache_read',
      'input_cache',
      'prompt_cache',
    ]),
    outputToken: pricingString(pricing, ['completion', 'output']),
    outputCacheToken: pricingString(pricing, ['output_cache_read', 'cache_write', 'output_cache']),
  };
}

/**
 * Formats a USD price per million tokens as a decimal USD-per-token string.
 * OpenRouter-style pricing strings are decimal; `String(n / 1e6)` would emit exponent
 * notation (e.g. `1.5e-7`), which clients cannot parse as a price.
 */
export function perTokenPriceString(perMillionUsd: number): string {
  if (perMillionUsd === 0) {
    return '0';
  }
  const perToken = perMillionUsd / 1_000_000;
  return perToken.toFixed(18).replace(/0+$/, '').replace(/\.$/, '');
}

/** OpenCode Go /models uses `cost.text` with USD per 1M tokens (base tier, no context overrides). */
function perMillionUsdToPerTokenString(price: unknown): string | null {
  if (typeof price === 'number' && Number.isFinite(price)) {
    return perTokenPriceString(price);
  }
  if (typeof price === 'string' && price.trim()) {
    const n = Number(price.trim());
    if (Number.isFinite(n)) {
      return perTokenPriceString(n);
    }
  }
  return null;
}

function pricingFieldsFromOpenCodeCost(item: Record<string, unknown>): CatalogPricingFields | null {
  const cost = item.cost;
  if (!isRecord(cost)) {
    return null;
  }
  const text = cost.text;
  if (!isRecord(text)) {
    return null;
  }
  const input = isRecord(text.input) ? text.input : null;
  const output = isRecord(text.output) ? text.output : null;
  const inputCache = input && isRecord(input.cache) ? input.cache : null;
  const inputToken = input ? perMillionUsdToPerTokenString(input.price) : null;
  const outputToken = output ? perMillionUsdToPerTokenString(output.price) : null;
  const inputCacheToken = inputCache ? perMillionUsdToPerTokenString(inputCache.read) : null;
  const outputCacheToken = inputCache ? perMillionUsdToPerTokenString(inputCache.write) : null;
  if (!inputToken && !outputToken && !inputCacheToken && !outputCacheToken) {
    return null;
  }
  return { inputToken, inputCacheToken, outputToken, outputCacheToken };
}

function mergePricingFields(
  openRouterStyle: CatalogPricingFields,
  openCodeCost: CatalogPricingFields | null,
): CatalogPricingFields {
  if (!openCodeCost) {
    return openRouterStyle;
  }
  return {
    inputToken: openCodeCost.inputToken ?? openRouterStyle.inputToken,
    inputCacheToken: openCodeCost.inputCacheToken ?? openRouterStyle.inputCacheToken,
    outputToken: openCodeCost.outputToken ?? openRouterStyle.outputToken,
    outputCacheToken: openCodeCost.outputCacheToken ?? openRouterStyle.outputCacheToken,
  };
}

/** Match OpenCode Go slugs to OpenRouter ids by normalized model tail (dots → hyphens). */
export function catalogPricingLookupKey(upstreamId: string): string {
  const base = upstreamId.replace(/^~+/, '').trim();
  const tail = base.includes('/') ? base.split('/').pop()! : base;
  return tail.replace(/\./g, '-').toLowerCase();
}

export function pricingLookupFromModelsJson(bodyText: string): Map<string, CatalogPricingFields> {
  const lookup = new Map<string, CatalogPricingFields>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText) as unknown;
  } catch {
    return lookup;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.data)) {
    return lookup;
  }
  for (const entry of parsed.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string') {
      continue;
    }
    const pricing = isRecord(entry.pricing) ? entry.pricing : {};
    const fields = pricingFieldsFromRecord(pricing);
    if (!fields.inputToken && !fields.outputToken) {
      continue;
    }
    lookup.set(catalogPricingLookupKey(entry.id), fields);
  }
  return lookup;
}

export function mergeMissingCatalogPricing(row: CatalogModelRow, lookup: Map<string, CatalogPricingFields>): void {
  if (row.providerId !== 'opencode-go') {
    return;
  }
  if (row.inputToken || row.outputToken) {
    return;
  }
  const parsed = parseThemisGateModelId(row.id);
  if (!parsed) {
    return;
  }
  const source = lookup.get(catalogPricingLookupKey(parsed.upstreamSlug));
  if (!source) {
    return;
  }
  if (!row.inputToken && source.inputToken) {
    row.inputToken = source.inputToken;
  }
  if (!row.inputCacheToken && source.inputCacheToken) {
    row.inputCacheToken = source.inputCacheToken;
  }
  if (!row.outputToken && source.outputToken) {
    row.outputToken = source.outputToken;
  }
  if (!row.outputCacheToken && source.outputCacheToken) {
    row.outputCacheToken = source.outputCacheToken;
  }
}

function pricingString(pricing: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const raw = pricing[key];
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return String(raw);
    }
  }
  return null;
}

function positiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function contextLengthFrom(item: Record<string, unknown>): number | null {
  const direct = positiveInt(item.context_length);
  if (direct) {
    return direct;
  }
  const limit = item.limit;
  if (isRecord(limit)) {
    const fromLimit = positiveInt(limit.context);
    if (fromLimit) {
      return fromLimit;
    }
  }
  const top = item.top_provider;
  if (isRecord(top)) {
    return positiveInt(top.context_length);
  }
  return null;
}

const AGGREGATOR_OWNERS = new Set(['opencode', 'openrouter', 'system']);

const CREATOR_BY_SLUG_PREFIX: Record<string, string> = {
  claude: 'anthropic',
  gpt: 'openai',
  grok: 'xai',
  gemini: 'google',
  glm: 'zhipu',
  deepseek: 'deepseek',
  kimi: 'moonshot',
  minimax: 'minimax',
  hy: 'tencent',
  step: 'stepfun',
  longcat: 'meituan',
  mimo: 'xiaomi',
};

function slugPrefix(upstreamId: string): string {
  const base = upstreamId.replace(/^~+/, '').trim();
  const slash = base.lastIndexOf('/');
  const tail = slash >= 0 ? base.slice(slash + 1) : base;
  const hyphen = tail.indexOf('-');
  return (hyphen >= 0 ? tail.slice(0, hyphen) : tail).toLowerCase();
}

function creatorFromUpstreamSlug(upstreamId: string): string {
  const prefix = slugPrefix(upstreamId);
  const mapped = CREATOR_BY_SLUG_PREFIX[prefix];
  if (mapped) {
    return mapped;
  }
  if (prefix.startsWith('qwen')) {
    return 'qwen';
  }
  if (prefix.startsWith('hy')) {
    return 'tencent';
  }
  return prefix || upstreamId;
}

function ownerFrom(upstreamId: string, item: Record<string, unknown>, providerId: ProviderId): string {
  if (upstreamId.includes('/')) {
    return upstreamId.split('/')[0]!.replace(/^~+/, '').trim();
  }
  const ownedBy = typeof item.owned_by === 'string' ? item.owned_by.trim() : '';
  if (
    ownedBy &&
    !AGGREGATOR_OWNERS.has(ownedBy.toLowerCase()) &&
    ownedBy !== providerId
  ) {
    return ownedBy;
  }
  const fromName = creatorFromModelName(item.name);
  if (fromName) {
    return fromName;
  }
  return creatorFromUpstreamSlug(upstreamId);
}

function creatorFromModelName(name: unknown): string | null {
  if (typeof name !== 'string') {
    return null;
  }
  const match = name.trim().match(/^([^:]+):/);
  if (!match) {
    return null;
  }
  const label = match[1]!.trim();
  if (!label) {
    return null;
  }
  return label.replace(/\s+/g, ' ').split(' ')[0]!.toLowerCase();
}

function pricingLooksFreeFromOpenCodeCost(item: Record<string, unknown>): boolean | null {
  const fields = pricingFieldsFromOpenCodeCost(item);
  if (!fields) {
    return null;
  }
  const values = [fields.inputToken, fields.outputToken, fields.inputCacheToken, fields.outputCacheToken];
  for (const raw of values) {
    if (raw === null) {
      continue;
    }
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) {
      return false;
    }
  }
  return true;
}

function pricingLooksFree(pricing: Record<string, unknown>): boolean {
  const keys = [
    'prompt',
    'completion',
    'request',
    'image',
    'input_cache_read',
    'input_cache_write',
    'cache_read',
    'cache_write',
    'output_cache_read',
  ];
  for (const key of keys) {
    const raw = pricing[key];
    if (raw === undefined) {
      continue;
    }
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (Number.isFinite(n) && n > 0) {
      return false;
    }
  }
  return true;
}

export function catalogRowsFromModelsJson(
  bodyText: string,
  providerId: ProviderId,
  freeSlugs: ReadonlySet<string>,
): CatalogModelRow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText) as unknown;
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.data)) {
    return [];
  }
  const rows: CatalogModelRow[] = [];
  for (const entry of parsed.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string') {
      continue;
    }
    const upstreamId = entry.id;
    const themisgateId = encodeThemisGateModelIdFromUpstream(providerId, upstreamId, freeSlugs);
    const { freeTier } = upstreamFreeTierFlag(providerId, upstreamId, freeSlugs);
    const pricing = isRecord(entry.pricing) ? entry.pricing : {};
    const costFree = pricingLooksFreeFromOpenCodeCost(entry);
    const free = freeTier || costFree === true || (costFree === null && pricingLooksFree(pricing));
    const displayName =
      typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : upstreamId;
    const priceFields = mergePricingFields(
      pricingFieldsFromRecord(pricing),
      pricingFieldsFromOpenCodeCost(entry),
    );
    rows.push({
      id: themisgateId,
      providerId,
      owner: ownerFrom(upstreamId, entry, providerId),
      model: displayName,
      contextLength: contextLengthFrom(entry),
      free,
      ...priceFields,
    });
  }
  return rows;
}
