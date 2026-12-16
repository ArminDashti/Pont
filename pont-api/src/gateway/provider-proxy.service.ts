import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import {
  apiStyleForPath,
  buildOpenCodeGoUpstreamUrl,
  catalogApiBaseUrl,
  getOpenCodeGoApiStyle,
  resolveOpenCodeGoApiStyle,
  supportsApiStyle,
  type OpenCodeGoApiStyle,
} from '@pont/opencode-go';

import { clientAuthorization } from '../auth/bearer.js';
import { type PontConfig, pontConfigKey } from '../config/pont.config.js';
import { apiErrorBody, apiSkinForPath, messageFromUpstreamError } from '../http/api-error.js';
import { type JsonObject, isJsonObject } from '../opencode-go/anthropic-bridge/json.js';
import {
  bridgeStream,
  translateRequestBody,
  translateResponseBody,
  type ApiKind,
} from '../opencode-go/protocol-bridge/chat-bridge.js';
import { rejectsSamplingParams } from '../opencode-go/sampling.util.js';
import { SESSION_HEADER, resolveSession, type SessionResolution } from '../opencode-go/session.util.js';
import { resolveClientIp } from '../logging/client-ip.js';
import {
  applyEndUserFromHeader,
  extractClientApp,
  extractTitle,
  parseJsonBody,
  readRequestModel,
  resolveClientAppHeader,
  PONT_END_USER_HEADER,
} from '../logging/request-meta.js';
import { extractUsage } from '../logging/usage.js';
import { ModelCatalogService } from '../models/model-catalog.service.js';
import { filterModels, parseModelListQuery } from '../models/model-query.js';
import { type ProviderDefinition } from '../providers/provider-definitions.js';
import { upstreamAuthHeaders } from '../providers/provider-auth.js';
import { ProviderRegistry } from '../providers/provider-registry.service.js';
import { EligibleModelsService } from '../settings/eligible-models.service.js';
import { ProviderKeysService } from '../settings/provider-keys.service.js';
import { UsageLimitsService } from '../settings/usage-limits.service.js';
import { ServicesService } from '../settings/services.service.js';
import { RequestEventsService } from '../store/request-events.service.js';
import { RequestLogRepository } from '../store/request-log.repository.js';
import { detectImageUsage } from './image-request.js';
import { ModelRoutingService, type ResolvedModel } from './model-routing.service.js';
import { UpstreamAuthService } from './upstream-auth.service.js';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
]);

/**
 * Client headers a bridge must preserve. `x-*` headers are forwarded wholesale (agent
 * session headers, OpenRouter metadata, Anthropic betas); the rest are the documented
 * per-upstream headers: OpenRouter app attribution (`HTTP-Referer`, `X-OpenRouter-*`),
 * Codex's non-`x-` session headers, and standard tracing/idempotency headers.
 */
const FORWARD_REQUEST_HEADERS = new Set([
  'accept',
  'content-type',
  'anthropic-version',
  'anthropic-beta',
  'openai-beta',
  'http-referer',
  'session_id',
  'session-id',
  'conversation_id',
  'traceparent',
  'tracestate',
  'idempotency-key',
  'priority',
]);

/**
 * Upstream headers describing the encoded bytes. fetch() already decodes the body (brotli/gzip) and the
 * length changes, so forwarding these would make clients decode plain bytes again and fail.
 */
const DECODED_BODY_HEADERS = new Set(['content-encoding', 'content-length']);

/** Upper bound on response text kept for usage parsing (about 4 MB); streaming still passes through. */
const MAX_CAPTURED_CHARS = 4_000_000;

type PathSuffix = 'chat/completions' | 'responses' | 'messages' | 'messages/count_tokens' | 'embeddings';

interface CompletionRecord {
  clientApp: string;
  username: string;
  provider: ProviderDefinition;
  routePrefix: string;
  pathSuffix: string;
  body: unknown;
  status: number;
  captured: string;
  startedAt: number;
  sessionId: string;
  clientIp: string;
  imageGeneration: boolean;
  imageProcessing: boolean;
}

/** Proxies OpenAI-style and Anthropic-style requests to any catalog provider, streaming and logging each call. */
@Injectable()
export class ProviderProxyService {
  private readonly logger = new Logger(ProviderProxyService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly upstreamAuth: UpstreamAuthService,
    private readonly services: ServicesService,
    private readonly requestLogs: RequestLogRepository,
    private readonly requestEvents: RequestEventsService,
    private readonly providerKeys: ProviderKeysService,
    private readonly registry: ProviderRegistry,
    private readonly eligibleModels: EligibleModelsService,
    private readonly routing: ModelRoutingService,
    private readonly catalog: ModelCatalogService,
    private readonly usageLimits?: UsageLimitsService,
  ) {}

  private userAgent(): string {
    return this.configService.getOrThrow<PontConfig>(pontConfigKey).userAgent;
  }

  /**
   * Unified `/api/v1/models` (also `/models/user`): every provider that has a key, merged into
   * one OpenRouter-shaped list of Pont ids and filtered with OpenRouter's query language.
   */
  async proxyUnifiedModels(req: Request, res: Response): Promise<void> {
    const username = this.authorizeOptional(req);
    const query = parseModelListQuery(req.query as Record<string, unknown>);
    const { models, total } = await this.mergedCatalog(username, query);

    res.status(200);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ object: 'list', data: models, total_count: total }));
  }

  /** `GET /api/v1/models/count` in the OpenRouter response shape. */
  async proxyUnifiedModelsCount(req: Request, res: Response): Promise<void> {
    const username = this.authorize(req);
    const query = parseModelListQuery({ ...(req.query as Record<string, unknown>), limit: '1000', offset: '0' });
    const { total } = await this.mergedCatalog(username, { ...query, limit: 1000, offset: 0 });
    res.status(200);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: { count: total } }));
  }

  private async mergedCatalog(
    username: string | undefined,
    query: ReturnType<typeof parseModelListQuery>,
  ): Promise<{ models: Record<string, unknown>[]; total: number }> {
    const providers = this.registry.list().filter((provider) => this.providerKeys.getKey(provider.id));
    const lists = await Promise.all(providers.map((provider) => this.catalog.models(provider.id)));
    const merged = lists
      .flat()
      .map((entry) => this.catalog.normalized(entry))
      .filter((item) => {
        if (typeof item.id !== 'string') {
          return false;
        }
        const id = item.id as string;
        return username
          ? this.eligibleModels.isEnabledForUser(username, id)
          : this.eligibleModels.isEnabled(id);
      });
    return filterModels(merged, query);
  }

  /**
   * `GET /api/v1/generation?id=…` and other OpenRouter catalog endpoints. These are OpenRouter
   * APIs; the admin's upstream key is used server-side and the response is passed through.
   */
  async proxyOpenRouterGet(req: Request, res: Response, path: string): Promise<void> {
    this.authorize(req);
    const provider = this.registry.get('openrouter');
    const key = this.providerKeys.getKey(provider.id);
    if (!key) {
      throw new BadGatewayException('OpenRouter is not configured on this gateway');
    }
    const queryIndex = req.originalUrl.indexOf('?');
    const search = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
    const headers = upstreamAuthHeaders(provider, key);
    headers.set('User-Agent', this.userAgent());
    headers.set('Accept', req.headers.accept ?? 'application/json');

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(`${provider.baseUrl}${path}${search}`, { method: 'GET', headers });
    } catch (error) {
      this.logger.error(`OpenRouter catalog request failed: ${path}`, error instanceof Error ? error.stack : error);
      throw new BadGatewayException('OpenRouter is unreachable');
    }
    await this.pipeUpstreamResponse(upstream, res);
  }

  /** Unified inference endpoint: the model picker decides the provider and API style. */
  async proxyRoutedCompletion(req: Request, res: Response, pathSuffix: PathSuffix): Promise<void> {
    await this.handleCompletion(req, res, pathSuffix);
  }

  private authorize(req: Request): string {
    const username = this.upstreamAuth.authorize(clientAuthorization(req.headers));
    this.services.assertEnabled(username);
    return username;
  }

  private authorizeOptional(req: Request): string | undefined {
    const authorization = clientAuthorization(req.headers);
    if (!authorization) {
      return undefined;
    }
    return this.authorize(req);
  }

  private async handleCompletion(req: Request, res: Response, pathSuffix: PathSuffix): Promise<void> {
    const startedAt = performance.now();
    const username = this.authorize(req);

    let body = await this.readRequestBody(req);
    let requestBody = parseJsonBody(body);
    const bodyBeforeEndUser = requestBody;
    requestBody = applyEndUserFromHeader(requestBody, req.headers[PONT_END_USER_HEADER], pathSuffix);
    if (requestBody !== bodyBeforeEndUser) {
      body = Buffer.from(JSON.stringify(requestBody));
    }
    const clientApp = extractClientApp(
      resolveClientAppHeader(req.headers) ?? req.headers['x-openrouter-title'] ?? req.headers['x-title'],
      requestBody,
    );
    const imageUsage = detectImageUsage(requestBody, pathSuffix);
    this.usageLimits?.assertWithinLimits(username, imageUsage);

    const modelName =
      isJsonObject(requestBody) && typeof requestBody.model === 'string' ? requestBody.model : undefined;
    const routed = await this.routing.resolve(modelName);
    this.eligibleModels.assertEligibleForUser(username, routed.pontModelId);
    const provider = routed.provider;
    const upstreamKey = this.upstreamAuth.resolveUpstreamApiKey(
      clientAuthorization(req.headers),
      provider,
    );

    const clientKind = clientKindForPath(pathSuffix);
    const upstream = this.upstreamTarget(pathSuffix, clientKind, routed);
    const bridgeKinds: { client: ApiKind; upstream: ApiKind } | undefined =
      clientKind === 'embeddings' || upstream.kind === 'embeddings' || upstream.kind === clientKind
        ? undefined
        : { client: clientKind, upstream: upstream.kind };
    const session = resolveSession({
      headers: req.headers as Record<string, string | string[] | undefined>,
      body: requestBody,
      username,
    });

    if (isJsonObject(requestBody) && requestBody.model !== routed.upstreamModelId) {
      requestBody = { ...requestBody, model: routed.upstreamModelId };
      body = Buffer.from(JSON.stringify(requestBody));
    }
    if (isJsonObject(requestBody) && provider.id === 'openrouter') {
      const withSession = this.withSessionId(requestBody, session);
      if (withSession !== requestBody) {
        requestBody = withSession;
        body = Buffer.from(JSON.stringify(requestBody));
      }
    }
    if (isJsonObject(requestBody) && provider.id === 'opencode-go') {
      const sanitized = this.sanitizeSampling(requestBody, routed);
      if (sanitized !== requestBody) {
        requestBody = sanitized;
        body = Buffer.from(JSON.stringify(requestBody));
      }
    }

    let upstreamBody: Buffer | undefined = body;
    if (bridgeKinds && isJsonObject(requestBody)) {
      const translated = translateRequestBody(bridgeKinds.client, bridgeKinds.upstream, requestBody);
      upstreamBody = Buffer.from(JSON.stringify(translated));
    }

    const url = this.upstreamUrl(provider, pathSuffix, upstream, routed);
    const headers = this.buildUpstreamHeaders(provider, upstreamKey, session, req, {
      clientKind,
      contentLength: upstreamBody?.length,
    });
    const echoSessionId = provider.id === 'opencode-go' && session.generated ? session.sessionId : undefined;

    let status = 502;
    let captured = '';
    try {
      const response = await this.fetchUpstream(provider, url, headers, upstreamBody);
      status = response.status;
      if (!response.ok && bridgeKinds) {
        captured = await this.failBridgedResponse(response, res, pathSuffix, echoSessionId);
      } else {
        captured = bridgeKinds
          ? await this.pipeBridgedResponse(response, res, {
              clientKind: bridgeKinds.client,
              upstreamKind: bridgeKinds.upstream,
              stream: isJsonObject(requestBody) && requestBody.stream === true,
              echoSessionId,
              pathSuffix,
            })
          : await this.pipeUpstreamResponse(response, res, echoSessionId);
      }
    } finally {
      this.recordCompletion({
        clientApp,
        username,
        provider,
        routePrefix: '/api/v1',
        pathSuffix,
        body: requestBody,
        status,
        captured,
        startedAt,
        sessionId: session.sessionId,
        clientIp: resolveClientIp(req),
        imageGeneration: imageUsage.generation,
        imageProcessing: imageUsage.processing,
      });
    }
  }

  /** Upstream protocol the request must be sent in. */
  private upstreamTarget(
    pathSuffix: PathSuffix,
    clientKind: ApiKind | 'embeddings',
    routed: ResolvedModel,
  ): { kind: ApiKind | 'embeddings'; style?: OpenCodeGoApiStyle } {
    if (clientKind === 'embeddings') {
      return { kind: 'embeddings', style: 'embeddings' };
    }
    if (routed.provider.id !== 'opencode-go') {
      if (pathSuffix === 'messages/count_tokens' && routed.provider.id === 'openrouter') {
        throw new NotFoundException(
          'OpenRouter does not expose /messages/count_tokens; use a Messages-native OpenCode Go model for token counting.',
        );
      }
      return { kind: clientKind };
    }

    const entry = routed.openCodeGo;
    const requestedStyle = apiStyleForPath(pathSuffix);
    if (requestedStyle === 'messages' && entry && supportsApiStyle(entry, 'messages')) {
      return { kind: 'messages', style: 'messages' };
    }
    const style = entry
      ? resolveOpenCodeGoApiStyle(routed.upstreamModelId, entry)
      : getOpenCodeGoApiStyle(routed.upstreamModelId);
    const kind = protocolKindForGoStyle(style);
    if (!kind) {
      throw new BadRequestException(
        `Model "${routed.upstreamModelId}" is only served through the OpenCode Go ${style} API, which this gateway does not expose on this endpoint.`,
      );
    }
    if (pathSuffix === 'messages/count_tokens' && kind !== 'messages') {
      throw new BadRequestException(
        'Token counting requires a Messages-native model (for example ocg-claude-haiku-5-5).',
      );
    }
    return { kind, style };
  }

  private upstreamUrl(
    provider: ProviderDefinition,
    pathSuffix: PathSuffix,
    upstream: { kind: ApiKind | 'embeddings'; style?: OpenCodeGoApiStyle },
    routed: ResolvedModel,
  ): string {
    if (provider.id !== 'opencode-go') {
      return `${provider.baseUrl}/${pathSuffix}`;
    }
    const style = upstream.style ?? 'chat';
    return buildOpenCodeGoUpstreamUrl(provider.baseUrl, {
      kind: 'completion',
      style,
      model: routed.upstreamModelId,
      apiBaseUrl: catalogApiBaseUrl(routed.openCodeGo, style),
      countTokens: pathSuffix === 'messages/count_tokens',
    });
  }

  /** Adds OpenRouter's sticky session id when the client did not set one. */
  private withSessionId(body: JsonObject, session: SessionResolution): JsonObject {
    if (typeof body.session_id === 'string' && body.session_id.trim()) {
      return body;
    }
    return { ...body, session_id: session.sessionId };
  }

  /**
   * Removes sampling parameters the model does not accept: catalog capabilities first
   * (`temperature: false`), plus the Claude-name rule for newer Messages models.
   */
  private sanitizeSampling(body: JsonObject, routed: ResolvedModel): JsonObject {
    const keys = new Set<string>();
    if (rejectsSamplingParams(routed.upstreamModelId)) {
      keys.add('temperature');
      keys.add('top_p');
      keys.add('top_k');
    }
    const capabilities = isJsonObject(routed.openCodeGo?.capabilities)
      ? (routed.openCodeGo?.capabilities as Record<string, unknown>)
      : {};
    for (const key of ['temperature', 'top_p', 'top_k']) {
      if (capabilities[key] === false) {
        keys.add(key);
      }
    }
    if (keys.size === 0) {
      return body;
    }
    const copy: JsonObject = { ...body };
    let changed = false;
    for (const key of keys) {
      if (key in copy) {
        delete copy[key];
        changed = true;
      }
    }
    return changed ? copy : body;
  }

  private recordCompletion(record: CompletionRecord): void {
    try {
      const usage = extractUsage(record.captured);
      const model = readRequestModel(record.body);
      const requestJson =
        record.body !== undefined && record.body !== null ? JSON.stringify(record.body) : '';
      const entry = this.requestLogs.insert({
        createdAt: new Date(),
        app: record.clientApp,
        title: extractTitle(record.body, record.pathSuffix),
        username: record.username,
        providerModel: `${record.provider.id}/${model ?? 'unknown'}`,
        path: `${record.routePrefix}/${record.pathSuffix}`,
        sessionId: record.sessionId,
        clientIp: record.clientIp,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens: usage.totalTokens,
        inputCacheTokens: usage.inputCacheTokens,
        outputCacheTokens: usage.outputCacheTokens,
        durationMs: Math.round(performance.now() - record.startedAt),
        status: record.status,
        imageGeneration: record.imageGeneration,
        imageProcessing: record.imageProcessing,
        requestJson,
        responseCapture: record.captured,
      });
      this.requestEvents.publish(entry);
    } catch (error) {
      this.logger.error('Failed to record gateway request', error instanceof Error ? error.stack : error);
    }
  }

  private async readRequestBody(req: Request): Promise<Buffer | undefined> {
    if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') {
      return undefined;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    if (chunks.length === 0) {
      return undefined;
    }
    return Buffer.concat(chunks);
  }

  private clientUserAgent(req: Request): string | undefined {
    const raw = req.headers['user-agent'];
    const value = Array.isArray(raw) ? raw[0] : raw;
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed || undefined;
  }

  private buildUpstreamHeaders(
    provider: ProviderDefinition,
    upstreamKey: string,
    session: SessionResolution,
    req: Request,
    options: { clientKind: ApiKind | 'embeddings'; contentLength?: number },
  ): Headers {
    // Provider auth and default headers first; client headers below may override defaults such as anthropic-version
    const headers = upstreamAuthHeaders(provider, upstreamKey);
    // A bridge identifies the client to the upstream (OpenCode Go asks for the agent's own UA).
    headers.set('User-Agent', this.clientUserAgent(req) ?? this.userAgent());
    if (provider.id === 'opencode-go' && session.sendOpencodeHeader) {
      headers.set(SESSION_HEADER, session.sessionId);
    }
    if (options.clientKind === 'messages' && !headers.has('anthropic-version')) {
      headers.set('anthropic-version', '2023-06-01');
    }

    for (const [key, value] of Object.entries(req.headers)) {
      if (!value) {
        continue;
      }
      const lower = key.toLowerCase();
      // Client credentials are never forwarded; the upstream key above replaces them
      if (HOP_BY_HOP.has(lower) || lower === 'authorization' || lower === 'x-api-key' || lower === 'user-agent') {
        continue;
      }
      if (FORWARD_REQUEST_HEADERS.has(lower) || lower.startsWith('x-')) {
        headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
    }

    if (options.contentLength !== undefined) {
      headers.set('content-length', String(options.contentLength));
    }
    return headers;
  }

  private async fetchUpstream(
    provider: ProviderDefinition,
    url: string,
    headers: Headers,
    body: Buffer | undefined,
  ): Promise<globalThis.Response> {
    try {
      return await fetch(url, {
        method: 'POST',
        headers,
        body: body ? new Uint8Array(body) : undefined,
      });
    } catch (error) {
      this.logger.error(`Upstream request failed: ${url}`, error instanceof Error ? error.stack : error);
      throw new BadGatewayException(`${provider.label} is unreachable`);
    }
  }

  /** Copies upstream response headers, skipping hop-by-hop and stale body-encoding headers. */
  private copyResponseHeaders(upstream: globalThis.Response, res: Response, contentType?: string): void {
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP.has(lower) || DECODED_BODY_HEADERS.has(lower) || lower === 'content-type') {
        return;
      }
      res.setHeader(key, value);
    });
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }
  }

  /** Translates an upstream error into the client's API skin on bridged paths. */
  private async failBridgedResponse(
    upstream: globalThis.Response,
    res: Response,
    pathSuffix: PathSuffix,
    echoSessionId?: string,
  ): Promise<string> {
    const text = await upstream.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
    const message = messageFromUpstreamError(payload) ?? `Upstream returned ${upstream.status}`;
    const body = apiErrorBody(apiSkinForPath(pathSuffix), { status: upstream.status, message });
    const serialized = JSON.stringify(body);

    res.status(upstream.status);
    this.copyResponseHeaders(upstream, res, 'application/json');
    if (echoSessionId) {
      res.setHeader(SESSION_HEADER, echoSessionId);
    }
    res.end(serialized);
    return serialized;
  }

  /** Streams the upstream response to the client and returns the captured text for usage parsing. */
  private async pipeUpstreamResponse(
    upstream: globalThis.Response,
    res: Response,
    echoSessionId?: string,
  ): Promise<string> {
    res.status(upstream.status);
    this.copyResponseHeaders(upstream, res, upstream.headers.get('content-type') ?? undefined);
    if (echoSessionId) {
      res.setHeader(SESSION_HEADER, echoSessionId);
    }
    if (!upstream.body) {
      res.end();
      return '';
    }

    const reader = upstream.body.getReader();
    res.on('close', () => {
      void reader.cancel().catch(() => undefined);
    });

    const decoder = new TextDecoder();
    let captured = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (captured.length < MAX_CAPTURED_CHARS) {
        captured += decoder.decode(value, { stream: true });
      }
      if (!res.write(value)) {
        await Promise.race([once(res, 'drain'), once(res, 'close')]);
      }
    }
    captured += decoder.decode();
    res.end();
    return captured;
  }

  /** Streams a protocol-bridged response, converting SSE events or the JSON body to the client skin. */
  private async pipeBridgedResponse(
    upstream: globalThis.Response,
    res: Response,
    options: {
      clientKind: ApiKind;
      upstreamKind: ApiKind;
      stream: boolean;
      echoSessionId?: string;
      pathSuffix: PathSuffix;
    },
  ): Promise<string> {
    res.status(upstream.status);
    this.copyResponseHeaders(upstream, res, options.stream ? 'text/event-stream' : 'application/json');
    if (options.echoSessionId) {
      res.setHeader(SESSION_HEADER, options.echoSessionId);
    }
    if (!upstream.body) {
      res.end();
      return '';
    }

    const reader = upstream.body.getReader();
    res.on('close', () => {
      void reader.cancel().catch(() => undefined);
    });

    const decoder = new TextDecoder();
    let captured = '';
    const emit = async (text: string): Promise<void> => {
      if (!text) {
        return;
      }
      if (captured.length < MAX_CAPTURED_CHARS) {
        captured += text;
      }
      if (!res.write(text)) {
        await Promise.race([once(res, 'drain'), once(res, 'close')]);
      }
    };

    if (options.stream) {
      const converter = bridgeStream(options.clientKind, options.upstreamKind);
      if (!converter) {
        res.end();
        return captured;
      }
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        await emit(converter.feed(decoder.decode(value, { stream: true })));
      }
      await emit(converter.feed(decoder.decode()));
      await emit(converter.flush());
      res.end();
      return captured;
    }

    let raw = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      await emit(raw);
      res.end();
      return captured;
    }
    if (isJsonObject(payload) && isJsonObject(payload.error)) {
      const message = messageFromUpstreamError(payload) ?? 'Upstream generation failed';
      res.status(502);
      await emit(JSON.stringify(apiErrorBody(apiSkinForPath(options.pathSuffix), { status: 502, message })));
      res.end();
      return captured;
    }
    await emit(
      JSON.stringify(
        translateResponseBody(options.clientKind, options.upstreamKind, isJsonObject(payload) ? payload : {}),
      ),
    );
    res.end();
    return captured;
  }
}

function clientKindForPath(pathSuffix: PathSuffix): ApiKind | 'embeddings' {
  switch (pathSuffix) {
    case 'chat/completions':
      return 'chat';
    case 'responses':
      return 'responses';
    case 'messages':
    case 'messages/count_tokens':
      return 'messages';
    case 'embeddings':
      return 'embeddings';
  }
}

function protocolKindForGoStyle(style: OpenCodeGoApiStyle): ApiKind | undefined {
  switch (style) {
    case 'chat':
      return 'chat';
    case 'messages':
      return 'messages';
    case 'responses':
      return 'responses';
    default:
      return undefined;
  }
}
