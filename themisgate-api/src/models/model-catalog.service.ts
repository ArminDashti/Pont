import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type OpenCodeGoCatalogModel, buildOpenCodeGoUpstreamUrl } from '@themisgate/opencode-go';

import { type ThemisGateConfig, themisgateConfigKey } from '../config/themisgate.config.js';
import { upstreamAuthHeaders } from '../providers/provider-auth.js';
import { type ProviderDefinition, type ProviderId } from '../providers/provider-definitions.js';
import { ProviderRegistry } from '../providers/provider-registry.service.js';
import { ProviderKeysService } from '../settings/provider-keys.service.js';
import { encodeThemisGateModelIdFromUpstream } from './themisgate-model-id.js';
import { perTokenPriceString } from './upstream-model-catalog.js';

/** One model as the gateway knows it: the upstream id and the ThemisGate id it is listed under. */
export interface CatalogModel {
  providerId: ProviderId;
  themisgateId: string;
  upstreamId: string;
  /** Upstream object, untouched (OpenRouter entries are already in the OpenRouter schema). */
  raw: Record<string, unknown>;
  /** OpenCode Go routing/capability metadata, when this is an OpenCode Go model. */
  openCodeGo?: OpenCodeGoCatalogModel;
}

interface CacheEntry {
  models: CatalogModel[];
  fetchedAt: number;
}

const DEFAULT_TTL_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** Maps MIME-style modality names from the OpenCode Go catalog to OpenRouter modality names. */
export function openRouterModalities(values: unknown): string[] {
  const mapped = new Set<string>();
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== 'string') {
      continue;
    }
    const lower = value.trim().toLowerCase();
    if (lower === 'text' || lower === 'image' || lower === 'audio' || lower === 'video' || lower === 'file') {
      mapped.add(lower);
    } else if (lower.startsWith('image/')) {
      mapped.add('image');
    } else if (lower.startsWith('audio/')) {
      mapped.add('audio');
    } else if (lower.startsWith('video/')) {
      mapped.add('video');
    } else if (lower === 'application/pdf' || lower.startsWith('application/') || lower === 'document') {
      mapped.add('file');
    } else if (lower === 'embedding' || lower === 'decision') {
      mapped.add(lower);
    }
  }
  return [...mapped];
}

function goCostPrice(entry: OpenCodeGoCatalogModel, section: 'input' | 'output'): number | undefined {
  const text = isRecord(entry.cost) ? entry.cost.text : undefined;
  const part = isRecord(text) ? text[section] : undefined;
  return isRecord(part) ? numberValue(part.price) : undefined;
}

function goCachePrice(entry: OpenCodeGoCatalogModel, section: 'read' | 'write'): number | undefined {
  const text = isRecord(entry.cost) ? entry.cost.text : undefined;
  const input = isRecord(text) ? text.input : undefined;
  const cache = isRecord(input) ? input.cache : undefined;
  return isRecord(cache) ? numberValue(cache[section]) : undefined;
}

function goCapabilityFlag(entry: OpenCodeGoCatalogModel, key: string): boolean | undefined {
  const capabilities = isRecord(entry.capabilities) ? entry.capabilities : {};
  const value = capabilities[key];
  return typeof value === 'boolean' ? value : undefined;
}

function supportedParameters(entry: OpenCodeGoCatalogModel): string[] {
  const capabilities = isRecord(entry.capabilities) ? entry.capabilities : {};
  const parameters = new Set<string>(['max_tokens', 'stream', 'stop']);
  if (goCapabilityFlag(entry, 'temperature') !== false) {
    parameters.add('temperature');
  }
  if (goCapabilityFlag(entry, 'top_p') !== false) {
    parameters.add('top_p');
  }
  if (goCapabilityFlag(entry, 'top_k') !== false) {
    parameters.add('top_k');
  }
  const tools = isRecord(capabilities.tools) ? capabilities.tools : undefined;
  if (tools?.supported === true) {
    parameters.add('tools');
    parameters.add('tool_choice');
  }
  if (capabilities.reasoning !== undefined) {
    parameters.add('reasoning');
    parameters.add('include_reasoning');
  }
  if (goCapabilityFlag(entry, 'structured_output') === true) {
    parameters.add('response_format');
    parameters.add('structured_outputs');
  }
  return [...parameters];
}

/**
 * Converts an OpenCode Go catalog entry into the OpenRouter model schema, so clients that
 * consume `GET /api/v1/models` see one normalized shape regardless of the upstream.
 * Go prices are USD per million tokens; OpenRouter prices are USD per token.
 */
export function normalizeGoModel(entry: OpenCodeGoCatalogModel, themisgateId: string): Record<string, unknown> {
  const inputPrice = goCostPrice(entry, 'input');
  const outputPrice = goCostPrice(entry, 'output');
  const cacheRead = goCachePrice(entry, 'read');
  const cacheWrite = goCachePrice(entry, 'write');
  const limit = isRecord(entry.limit) ? entry.limit : {};
  const modalities = isRecord(entry.modalities) ? entry.modalities : {};
  const pricing: Record<string, string> = {
    prompt: inputPrice === undefined ? '0' : perTokenPriceString(inputPrice),
    completion: outputPrice === undefined ? '0' : perTokenPriceString(outputPrice),
    request: '0',
    image: '0',
  };
  if (cacheRead !== undefined) {
    pricing.input_cache_read = perTokenPriceString(cacheRead);
  }
  if (cacheWrite !== undefined) {
    pricing.input_cache_write = perTokenPriceString(cacheWrite);
  }
  const normalized: Record<string, unknown> = {
    ...entry,
    id: themisgateId,
    object: 'model',
    context_length: numberValue(limit.context) ?? null,
    architecture: {
      input_modalities: openRouterModalities(modalities.input),
      output_modalities: openRouterModalities(modalities.output),
      tokenizer: null,
      instruct_type: null,
    },
    pricing,
    top_provider: {
      context_length: numberValue(limit.context) ?? null,
      max_completion_tokens: numberValue(limit.output) ?? null,
      is_moderated: false,
    },
    supported_parameters: supportedParameters(entry),
    per_request_limits: null,
  };
  return normalized;
}

/**
 * Caches each provider's `/models` catalog for routing, model listing, and native-id
 * resolution. The OpenRouter and OpenCode Go catalogs are both public, so they can be read
 * without a key; requests still authenticate when a key is configured.
 */
@Injectable()
export class ModelCatalogService implements OnModuleInit {
  private readonly logger = new Logger(ModelCatalogService.name);
  private readonly cache = new Map<ProviderId, CacheEntry>();
  private readonly inflight = new Map<ProviderId, Promise<CatalogModel[]>>();
  private readonly ttlMs: number;
  private readonly timeoutMs: number;

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly providerKeys: ProviderKeysService,
    private readonly configService: ConfigService,
  ) {
    const config = this.configService.get<ThemisGateConfig>(themisgateConfigKey);
    this.ttlMs = Math.max(config?.modelCatalogTtlMs ?? DEFAULT_TTL_MS, 1_000);
    this.timeoutMs = Math.max(config?.modelCatalogTimeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000);
  }

  /** Warm both catalogs in the background so the first routed request resolves exactly. */
  onModuleInit(): void {
    void Promise.all([this.models('openrouter'), this.models('opencode-go')]).catch((error: unknown) => {
      this.logger.warn(`Model catalog warm-up failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Cached catalog for one provider: fresh entries are returned directly, stale ones refresh. */
  async models(providerId: ProviderId, options?: { refresh?: boolean }): Promise<CatalogModel[]> {
    const cached = this.cache.get(providerId);
    const fresh = cached !== undefined && Date.now() - cached.fetchedAt < this.ttlMs;
    if (cached && fresh && !options?.refresh) {
      return cached.models;
    }
    if (!options?.refresh && cached) {
      // Refresh in the background; serve the stale catalog meanwhile (a slow upstream must
      // never stall inference requests).
      void this.refresh(providerId).catch(() => undefined);
      return cached.models;
    }
    return this.refresh(providerId);
  }

  /** Synchronous cache lookup used on the request path; never triggers a fetch. */
  peek(providerId: ProviderId): CatalogModel[] {
    return this.cache.get(providerId)?.models ?? [];
  }

  /** Exact ThemisGate-id lookup in the cached catalogs. */
  findByThemisGateId(themisgateId: string): CatalogModel | undefined {
    const parsed = themisgateId.trim();
    for (const provider of this.registry.list()) {
      const found = this.peek(provider.id).find((model) => model.themisgateId === parsed);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  /** Exact upstream-id lookup in the cached catalogs. */
  findByUpstreamId(providerId: ProviderId, upstreamId: string): CatalogModel | undefined {
    const target = upstreamId.trim();
    return this.peek(providerId).find((model) => model.upstreamId === target);
  }

  /** Production cached lookups; may fetch once when the catalog is cold. */
  async findUpstream(providerId: ProviderId, upstreamId: string): Promise<CatalogModel | undefined> {
    const cached = this.findByUpstreamId(providerId, upstreamId);
    if (cached) {
      return cached;
    }
    const models = await this.models(providerId);
    return models.find((model) => model.upstreamId === upstreamId.trim());
  }

  async findNative(modelId: string): Promise<CatalogModel | undefined> {
    const trimmed = modelId.trim();
    if (!trimmed) {
      return undefined;
    }
    const providers: ProviderId[] = trimmed.includes('/')
      ? ['openrouter', 'opencode-go']
      : ['opencode-go', 'openrouter'];
    for (const providerId of providers) {
      const models = await this.models(providerId);
      const exact = models.find((model) => model.upstreamId === trimmed);
      if (exact) {
        return exact;
      }
      if (trimmed.startsWith('~')) {
        const alias = models.find((model) => model.upstreamId === trimmed.slice(1));
        if (alias) {
          return alias;
        }
      }
    }
    return undefined;
  }

  /** OpenCode Go catalog entry for a model slug, from the cache only. */
  peekGoModel(upstreamId: string | undefined): OpenCodeGoCatalogModel | undefined {
    if (!upstreamId) {
      return undefined;
    }
    return this.findByUpstreamId('opencode-go', upstreamId)?.openCodeGo;
  }

  /** Canonical ThemisGate id for an upstream id, using the provider's free-tier rules. */
  themisgateIdFor(providerId: ProviderId, upstreamId: string): string {
    return encodeThemisGateModelIdFromUpstream(providerId, upstreamId, this.providerKeys.freeModelSlugs());
  }

  /** OpenRouter-style normalized catalog entry for an OpenCode Go model. */
  normalized(model: CatalogModel): Record<string, unknown> {
    if (model.openCodeGo) {
      return normalizeGoModel(model.openCodeGo, model.themisgateId);
    }
    return { ...model.raw, id: model.themisgateId };
  }

  invalidate(providerId?: ProviderId): void {
    if (providerId) {
      this.cache.delete(providerId);
      return;
    }
    this.cache.clear();
  }

  private provider(providerId: ProviderId): ProviderDefinition {
    return this.registry.get(providerId);
  }

  private async refresh(providerId: ProviderId): Promise<CatalogModel[]> {
    const pending = this.inflight.get(providerId);
    if (pending) {
      return pending;
    }
    const request = this.fetchModels(providerId)
      .then((models) => {
        this.cache.set(providerId, { models, fetchedAt: Date.now() });
        return models;
      })
      .catch((error: unknown) => {
        const stale = this.cache.get(providerId);
        this.logger.warn(
          `Model catalog refresh failed for ${providerId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (stale) {
          return stale.models;
        }
        return [] as CatalogModel[];
      })
      .finally(() => {
        this.inflight.delete(providerId);
      });
    this.inflight.set(providerId, request);
    return request;
  }

  private async fetchModels(providerId: ProviderId): Promise<CatalogModel[]> {
    const provider = this.provider(providerId);
    const key = this.providerKeys.getKey(providerId);
    const url =
      providerId === 'opencode-go'
        ? buildOpenCodeGoUpstreamUrl(provider.baseUrl, { kind: 'models' })
        : `${provider.baseUrl}/models`;

    // The OpenRouter and OpenCode Go catalogs are public and reject *invalid* credentials,
    // so read them anonymously first and only authenticate when the endpoint demands it.
    const anonymous = new Headers({ 'User-Agent': this.userAgent(), Accept: 'application/json' });
    let response = await fetch(url, { method: 'GET', headers: anonymous, signal: AbortSignal.timeout(this.timeoutMs) });
    if (response.status === 401 && key) {
      const authenticated = upstreamAuthHeaders(provider, key);
      authenticated.set('User-Agent', this.userAgent());
      authenticated.set('Accept', 'application/json');
      response = await fetch(url, {
        method: 'GET',
        headers: authenticated,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    }
    if (!response.ok) {
      throw new Error(`GET ${url} returned ${response.status}`);
    }
    const parsed: unknown = await response.json();
    const data = isRecord(parsed) && Array.isArray(parsed.data) ? parsed.data : [];
    return this.toCatalogModels(providerId, data);
  }

  private toCatalogModels(providerId: ProviderId, data: unknown[]): CatalogModel[] {
    const freeSlugs = this.providerKeys.freeModelSlugs();
    const models: CatalogModel[] = [];
    const seen = new Set<string>();
    for (const entry of data) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
        continue;
      }
      const upstreamId = entry.id.trim();
      const themisgateId = encodeThemisGateModelIdFromUpstream(providerId, upstreamId, freeSlugs);
      if (seen.has(themisgateId)) {
        continue;
      }
      seen.add(themisgateId);
      models.push({
        providerId,
        themisgateId,
        upstreamId,
        raw: entry,
        ...(providerId === 'opencode-go' ? { openCodeGo: entry as OpenCodeGoCatalogModel } : {}),
      });
    }
    return models;
  }

  private userAgent(): string {
    return this.configService.get<ThemisGateConfig>(themisgateConfigKey)?.userAgent ?? 'themisgate/0.1.0';
  }
}
