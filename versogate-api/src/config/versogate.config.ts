import { DEFAULT_OPENCODE_GO_INFERENCE_BASE, normalizeOpenCodeGoBase } from '@versogate/opencode-go';
import { registerAs } from '@nestjs/config';
import { resolve } from 'node:path';

export const versogateConfigKey = 'versogate';

export const DEFAULT_OPENCODE_ZEN_BASE = 'https://opencode.ai/zen/v1';

export interface VersoGateConfig {
  upstreamBaseUrl: string;
  opencodeZenBaseUrl: string;
  platformApiKey: string | undefined;
  dbPath: string;
  userAgent: string;
  port: number;
  webuiOrigin: string;
  webuiDist: string | undefined;
  /** How long a provider `/models` catalog stays fresh (ms). */
  modelCatalogTtlMs: number;
  /** Timeout for a provider `/models` request (ms). */
  modelCatalogTimeoutMs: number;
}

export default registerAs(
  versogateConfigKey,
  (): VersoGateConfig => ({
    upstreamBaseUrl: normalizeOpenCodeGoBase(
      process.env.OPENCODE_GO_BASE_URL ?? DEFAULT_OPENCODE_GO_INFERENCE_BASE,
    ),
    opencodeZenBaseUrl: (process.env.OPENCODE_ZEN_BASE_URL ?? DEFAULT_OPENCODE_ZEN_BASE).replace(/\/$/, ''),
    platformApiKey: process.env.OPENCODE_GO_API_KEY?.trim() || undefined,
    dbPath: process.env.VERSOGATE_DB_PATH?.trim() || 'data/versogate.db',
    userAgent: process.env.VERSOGATE_USER_AGENT?.trim() || 'versogate/0.1.0',
    port: Number(process.env.VERSOGATE_PORT ?? 9880),
    webuiOrigin: process.env.VERSOGATE_WEBUI_ORIGIN?.trim() || 'http://127.0.0.1:9881',
    webuiDist: process.env.VERSOGATE_WEBUI_DIST?.trim() ? resolve(process.env.VERSOGATE_WEBUI_DIST.trim()) : undefined,
    modelCatalogTtlMs: Number(process.env.VERSOGATE_MODEL_CATALOG_TTL_MS ?? 300_000),
    modelCatalogTimeoutMs: Number(process.env.VERSOGATE_MODEL_CATALOG_TIMEOUT_MS ?? 20_000),
  }),
);
