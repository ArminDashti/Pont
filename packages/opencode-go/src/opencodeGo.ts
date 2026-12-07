/**
 * OpenCode Go routes each model to exactly one upstream API: chat completions, responses,
 * messages (Anthropic), Google generateContent/interactions, systemone, or embeddings.
 *
 * The authoritative routing table is https://opencode.ai/inference/go/v1/models: every model
 * entry carries an `api` map (with per-API `base_url`), a `recommended_api`, and capability
 * metadata. The static table below is only a fallback for when the catalog is unreachable.
 */

export type OpenCodeGoApiStyle =
  | 'chat'
  | 'responses'
  | 'messages'
  | 'google'
  | 'interactions'
  | 'embeddings'
  | 'systemone';

/** API names used by the OpenCode Go model catalog (`api` keys, `recommended_api`). */
export type OpenCodeGoCatalogApiName =
  | 'chat-completions'
  | 'responses'
  | 'messages'
  | 'generate-content'
  | 'interactions'
  | 'embeddings'
  | 'systemone';

export interface OpenCodeGoCatalogApi {
  base_url?: string;
  compatibility?: {
    reasoning_field?: string;
    media_input?: string;
    [key: string]: unknown;
  };
  capabilities?: Record<string, unknown>;
  sdk?: Record<string, string>;
  [key: string]: unknown;
}

/** The subset of the OpenCode Go `/v1/models` entry that this package uses. */
export interface OpenCodeGoCatalogModel {
  id: string;
  recommended_api?: string;
  api?: Record<string, OpenCodeGoCatalogApi>;
  capabilities?: Record<string, unknown>;
  limit?: { context?: number; output?: number };
  type?: string;
  [key: string]: unknown;
}

/** Default upstream root from https://opencode.ai/docs/go */
export const DEFAULT_OPENCODE_GO_INFERENCE_BASE = 'https://opencode.ai/inference/go';

/**
 * Fallback table, refreshed from the live catalog. Catalog metadata wins whenever it is
 * available; these sets keep routing correct while the catalog request is in flight.
 */
const messagesModels = new Set([
  'claude-haiku-5-5',
  'qwen3.8-flash',
  'qwen3.8-max',
  'qwen4-max',
  'qwen3.7-plus',
  'minimax-m3',
  'minimax-m2.7',
  'minimax-m4',
]);

const responsesModels = new Set([
  'gpt-6-luna',
  'gpt-5.6-luna',
  'grok-4.6',
  'grok-4.7',
  'muse-spark-1.3-contributor',
  'muse-spark-1.2-contributor',
  'subq-savant-1.4-free',
]);

const googleModels = new Set(['gemini-4-argon']);

const systemOneModels = new Set(['jev-1.14', 'gemini-decision-1', 'gpt-6-luna-decision']);

const embeddingModels = new Set(['text-embedding-3-small', 'qwen3-embedding-8b', 'gemini-embedding-2']);

const CATALOG_API_KIND: Readonly<Record<string, OpenCodeGoApiStyle>> = {
  'chat-completions': 'chat',
  responses: 'responses',
  messages: 'messages',
  'generate-content': 'google',
  interactions: 'interactions',
  embeddings: 'embeddings',
  systemone: 'systemone',
};

/** Maps a catalog API name (`chat-completions`, …) to the internal API style. */
export function apiStyleFromCatalogApiName(name: unknown): OpenCodeGoApiStyle | undefined {
  return typeof name === 'string' ? CATALOG_API_KIND[name] : undefined;
}

/** Every API style the catalog advertises for a model, in catalog order. */
export function catalogApiStyles(model: OpenCodeGoCatalogModel | undefined): OpenCodeGoApiStyle[] {
  const styles: OpenCodeGoApiStyle[] = [];
  for (const name of Object.keys(model?.api ?? {})) {
    const style = apiStyleFromCatalogApiName(name);
    if (style && !styles.includes(style)) {
      styles.push(style);
    }
  }
  return styles;
}

/** The model's `recommended_api` as an internal API style, when the catalog provides one. */
export function preferredCatalogApiStyle(
  model: OpenCodeGoCatalogModel | undefined,
): OpenCodeGoApiStyle | undefined {
  return apiStyleFromCatalogApiName(model?.recommended_api);
}

export function modelSlug(modelName: string): string {
  const base = modelName.includes('/') ? modelName.split('/').pop()! : modelName;
  return base.trim();
}

/** Static fallback routing for a model slug (used when catalog metadata is unavailable). */
export function getOpenCodeGoApiStyle(modelName: string): OpenCodeGoApiStyle {
  const slug = modelSlug(modelName);
  if (embeddingModels.has(slug)) {
    return 'embeddings';
  }
  if (systemOneModels.has(slug)) {
    return 'systemone';
  }
  if (googleModels.has(slug)) {
    return 'google';
  }
  if (messagesModels.has(slug)) {
    return 'messages';
  }
  if (
    responsesModels.has(slug) ||
    /^gpt-6/i.test(slug) ||
    /^gpt-5\.6/i.test(slug) ||
    /^grok-4/i.test(slug)
  ) {
    return 'responses';
  }
  return 'chat';
}

/**
 * Preferred API style for a model: the catalog's `recommended_api` first, then the static
 * fallback table. `catalogEntry` may be undefined while the catalog is unavailable.
 */
export function resolveOpenCodeGoApiStyle(
  modelName: string,
  catalogEntry?: OpenCodeGoCatalogModel,
): OpenCodeGoApiStyle {
  return preferredCatalogApiStyle(catalogEntry) ?? getOpenCodeGoApiStyle(modelName);
}

/** True when the catalog says the model serves the given API style. */
export function supportsApiStyle(
  model: OpenCodeGoCatalogModel | undefined,
  style: OpenCodeGoApiStyle,
): boolean {
  return catalogApiStyles(model).includes(style);
}

/** Catalog `base_url` for one of the model's API styles, when present. */
export function catalogApiBaseUrl(
  model: OpenCodeGoCatalogModel | undefined,
  style: OpenCodeGoApiStyle,
): string | undefined {
  for (const [name, api] of Object.entries(model?.api ?? {})) {
    if (apiStyleFromCatalogApiName(name) === style && typeof api.base_url === 'string') {
      return api.base_url;
    }
  }
  return undefined;
}

/** `compatibility` block for one of the model's API styles (e.g. reasoning_field). */
export function catalogCompatibility(
  model: OpenCodeGoCatalogModel | undefined,
  style: OpenCodeGoApiStyle,
): OpenCodeGoCatalogApi['compatibility'] | undefined {
  for (const [name, api] of Object.entries(model?.api ?? {})) {
    if (apiStyleFromCatalogApiName(name) === style) {
      return api.compatibility;
    }
  }
  return undefined;
}

/** API style for a client-facing path; null when the path is not an inference path. */
export function apiStyleForPath(pathSuffix: string): OpenCodeGoApiStyle | null {
  if (pathSuffix === 'chat/completions') {
    return 'chat';
  }
  if (pathSuffix === 'responses') {
    return 'responses';
  }
  if (pathSuffix === 'messages' || pathSuffix === 'messages/count_tokens') {
    return 'messages';
  }
  if (pathSuffix === 'embeddings') {
    return 'embeddings';
  }
  return null;
}

function isLegacyZenGoBase(base: string): boolean {
  return /\/zen\/go\/v1$/i.test(base.replace(/\/$/, ''));
}

/** Maps deprecated zen/go/v1 roots to the current inference/go upstream root. */
export function normalizeOpenCodeGoBase(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/$/, '');
  return isLegacyZenGoBase(trimmed) ? DEFAULT_OPENCODE_GO_INFERENCE_BASE : trimmed;
}

/** Path suffix appended to a catalog-provided `base_url` for each API style. */
function catalogPathSuffix(
  style: OpenCodeGoApiStyle,
  model: string | undefined,
  countTokens: boolean,
): string {
  const slug = modelSlug(model ?? '');
  switch (style) {
    case 'chat':
      return '/chat/completions';
    case 'responses':
      return '/responses';
    case 'messages':
      return countTokens ? '/messages/count_tokens' : '/messages';
    case 'embeddings':
      return '/embeddings';
    case 'google':
      return `/models/${slug}:generateContent`;
    case 'interactions':
      return `/models/${slug}`;
    case 'systemone':
      return '/systemone';
  }
}

/** Path suffix appended to the inference root when no catalog `base_url` is available. */
function fallbackPathSuffix(
  style: OpenCodeGoApiStyle,
  model: string | undefined,
  countTokens: boolean,
): string {
  const slug = modelSlug(model ?? '');
  switch (style) {
    case 'chat':
      return '/openai/v1/chat/completions';
    case 'responses':
      return '/openai/v1/responses';
    case 'messages':
      return countTokens ? '/anthropic/v1/messages/count_tokens' : '/anthropic/v1/messages';
    case 'embeddings':
      return '/openai/v1/embeddings';
    case 'google':
      return `/google/v1beta/models/${slug}:generateContent`;
    case 'interactions':
      return `/google/v1beta/models/${slug}`;
    case 'systemone':
      return '/systemone/v1/systemone';
  }
}

export type OpenCodeGoUpstreamTarget =
  | { kind: 'models' }
  | {
      kind: 'completion';
      style: OpenCodeGoApiStyle;
      model?: string;
      /** `base_url` advertised by the model catalog for this API style. */
      apiBaseUrl?: string;
      countTokens?: boolean;
    };

export function buildOpenCodeGoUpstreamUrl(
  inferenceBase: string,
  target: OpenCodeGoUpstreamTarget,
): string {
  const base = normalizeOpenCodeGoBase(inferenceBase);

  if (target.kind === 'models') {
    return `${base}/v1/models`;
  }

  const { style, model, apiBaseUrl, countTokens = false } = target;
  if (apiBaseUrl) {
    return `${apiBaseUrl.replace(/\/$/, '')}${catalogPathSuffix(style, model, countTokens)}`;
  }
  return `${base}${fallbackPathSuffix(style, model, countTokens)}`;
}
