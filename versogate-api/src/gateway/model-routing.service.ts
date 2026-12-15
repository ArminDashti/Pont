import { BadRequestException, Injectable } from '@nestjs/common';
import type { OpenCodeGoCatalogModel } from '@versogate/opencode-go';

import { ModelCatalogService, type CatalogModel } from '../models/model-catalog.service.js';
import {
  encodeVersoGateModelId,
  parseVersoGateModelId,
  resolveUpstreamModelId,
} from '../models/versogate-model-id.js';
import { type ProviderDefinition } from '../providers/provider-definitions.js';
import { ProviderRegistry } from '../providers/provider-registry.service.js';

export interface ResolvedModel {
  provider: ProviderDefinition;
  /** Canonical VersoGate model id: what the gateway lists, logs, and enforces eligibility on. */
  versogateModelId: string;
  /** Model id sent upstream. */
  upstreamModelId: string;
  /** Cached catalog entry, when the model is listed by its upstream. */
  catalogEntry?: CatalogModel;
  /** OpenCode Go routing/capability metadata, when the model belongs to OpenCode Go. */
  openCodeGo?: OpenCodeGoCatalogModel;
}

const MODEL_FORMS =
  'Use a VersoGate model id such as "or-anthropic-claude-sonnet-4.5" or "ocg-kimi-k3", ' +
  'or an upstream model id such as "anthropic/claude-sonnet-4.5" (OpenRouter) or "kimi-k3" (OpenCode Go).';

/**
 * Resolves a client `model` value to a provider and upstream model id.
 *
 * Both standards are accepted: VersoGate ids keep working (the prefix picks the provider), and
 * the upstreams' native ids (OpenRouter's `author/slug[:variant]`, OpenCode Go's bare slugs)
 * are accepted as a drop-in bridge. Native ids are matched against the cached catalogs so an
 * id the client got from `/models` always maps back exactly.
 */
@Injectable()
export class ModelRoutingService {
  constructor(
    private readonly catalog: ModelCatalogService,
    private readonly registry: ProviderRegistry,
  ) {}

  async resolve(modelId: string | undefined): Promise<ResolvedModel> {
    const trimmed = typeof modelId === 'string' ? modelId.trim() : '';
    if (!trimmed) {
      throw new BadRequestException('"model" is required. ' + MODEL_FORMS);
    }

    const parsed = parseVersoGateModelId(trimmed);
    if (parsed) {
      return this.fromVersoGateId(trimmed, parsed);
    }

    const native = await this.catalog.findNative(trimmed);
    if (native) {
      return this.fromCatalogEntry(native);
    }

    return this.fromNativeId(trimmed);
  }

  private fromVersoGateId(versogateModelId: string, parsed: NonNullable<ReturnType<typeof parseVersoGateModelId>>): ResolvedModel {
    const provider = this.registry.get(parsed.providerId);
    const exact = this.catalog.peek(provider.id).find((model) => model.versogateId === versogateModelId);
    const upstreamModelId = exact?.upstreamId ?? resolveUpstreamModelId(versogateModelId);
    if (!upstreamModelId) {
      throw new BadRequestException(`Unknown model "${versogateModelId}". ${MODEL_FORMS}`);
    }
    return {
      provider,
      versogateModelId: exact?.versogateId ?? versogateModelId,
      upstreamModelId,
      catalogEntry: exact,
      openCodeGo: this.catalog.peekGoModel(upstreamModelId),
    };
  }

  private fromCatalogEntry(entry: CatalogModel): ResolvedModel {
    return {
      provider: this.registry.get(entry.providerId),
      versogateModelId: entry.versogateId,
      upstreamModelId: entry.upstreamId,
      catalogEntry: entry,
      openCodeGo: entry.openCodeGo,
    };
  }

  /**
   * Unlisted native id. A slash means an OpenRouter `author/slug` id (OpenRouter itself
   * decides whether the model exists). A bare id must be listed by the OpenCode Go catalog;
   * if that catalog is unavailable, the slug is passed through so prefixed and native ids
   * keep working during an upstream outage.
   */
  private fromNativeId(modelId: string): ResolvedModel {
    if (modelId.includes('/')) {
      const provider = this.registry.get('openrouter');
      return {
        provider,
        versogateModelId: encodeVersoGateModelId('openrouter', modelId),
        upstreamModelId: modelId,
      };
    }
    if (this.catalog.peek('opencode-go').length > 0) {
      throw new BadRequestException(`Unknown model "${modelId}". ${MODEL_FORMS}`);
    }
    const provider = this.registry.get('opencode-go');
    return {
      provider,
      versogateModelId: encodeVersoGateModelId('opencode-go', modelId),
      upstreamModelId: modelId,
    };
  }
}
