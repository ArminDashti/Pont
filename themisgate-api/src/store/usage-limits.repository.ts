import { Injectable } from '@nestjs/common';

import { GatewayDatabase } from './gateway-database.js';

/** Per-user/group caps. `null` means unlimited. 0 blocks matching requests outright. */
export interface UsageLimits {
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  maxInputCacheTokens: number | null;
  maxOutputCacheTokens: number | null;
  maxRequests: number | null;
  maxImageGenerationRequests: number | null;
  maxImageProcessingRequests: number | null;
}

export const UNLIMITED_USAGE_LIMITS: UsageLimits = {
  maxInputTokens: null,
  maxOutputTokens: null,
  maxInputCacheTokens: null,
  maxOutputCacheTokens: null,
  maxRequests: null,
  maxImageGenerationRequests: null,
  maxImageProcessingRequests: null,
};

/** Lifetime totals from the request log. */
export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  inputCacheTokens: number;
  outputCacheTokens: number;
  imageGenerationRequests: number;
  imageProcessingRequests: number;
}

export const EMPTY_USAGE_TOTALS: UsageTotals = {
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  inputCacheTokens: 0,
  outputCacheTokens: 0,
  imageGenerationRequests: 0,
  imageProcessingRequests: 0,
};

interface LimitRow {
  max_input_tokens: number | null;
  max_output_tokens: number | null;
  max_input_cache_tokens: number | null;
  max_output_cache_tokens: number | null;
  max_requests: number | null;
  max_image_generation_requests: number | null;
  max_image_processing_requests: number | null;
}

const LIMIT_COLUMNS =
  'max_input_tokens, max_output_tokens, max_input_cache_tokens, max_output_cache_tokens, ' +
  'max_requests, max_image_generation_requests, max_image_processing_requests';

function toLimits(row: LimitRow | undefined): UsageLimits {
  if (!row) {
    return { ...UNLIMITED_USAGE_LIMITS };
  }
  return {
    maxInputTokens: row.max_input_tokens,
    maxOutputTokens: row.max_output_tokens,
    maxInputCacheTokens: row.max_input_cache_tokens,
    maxOutputCacheTokens: row.max_output_cache_tokens,
    maxRequests: row.max_requests,
    maxImageGenerationRequests: row.max_image_generation_requests,
    maxImageProcessingRequests: row.max_image_processing_requests,
  };
}

const USAGE_SQL = `
  SELECT COUNT(*) AS requests,
         COALESCE(SUM(prompt_tokens), 0) AS inputTokens,
         COALESCE(SUM(completion_tokens), 0) AS outputTokens,
         COALESCE(SUM(input_cache_tokens), 0) AS inputCacheTokens,
         COALESCE(SUM(output_cache_tokens), 0) AS outputCacheTokens,
         COALESCE(SUM(image_generation), 0) AS imageGenerationRequests,
         COALESCE(SUM(image_processing), 0) AS imageProcessingRequests
  FROM request_logs`;

@Injectable()
export class UsageLimitsRepository {
  constructor(private readonly database: GatewayDatabase) {}

  getUserLimits(username: string): UsageLimits {
    const row = this.database.db
      .prepare(`SELECT ${LIMIT_COLUMNS} FROM user_usage_limits WHERE username = ?`)
      .get(username) as unknown as LimitRow | undefined;
    return toLimits(row);
  }

  setUserLimits(username: string, limits: UsageLimits): UsageLimits {
    this.database.db
      .prepare(
        `INSERT INTO user_usage_limits (username, ${LIMIT_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(username) DO UPDATE SET
           max_input_tokens = excluded.max_input_tokens,
           max_output_tokens = excluded.max_output_tokens,
           max_input_cache_tokens = excluded.max_input_cache_tokens,
           max_output_cache_tokens = excluded.max_output_cache_tokens,
           max_requests = excluded.max_requests,
           max_image_generation_requests = excluded.max_image_generation_requests,
           max_image_processing_requests = excluded.max_image_processing_requests`,
      )
      .run(username, ...limitValues(limits));
    return limits;
  }

  deleteUserLimits(username: string): void {
    this.database.db.prepare('DELETE FROM user_usage_limits WHERE username = ?').run(username);
  }

  getGroupLimits(groupId: string): UsageLimits {
    const row = this.database.db
      .prepare(`SELECT ${LIMIT_COLUMNS} FROM user_group_usage_limits WHERE group_id = ?`)
      .get(groupId) as unknown as LimitRow | undefined;
    return toLimits(row);
  }

  setGroupLimits(groupId: string, limits: UsageLimits): UsageLimits {
    this.database.db
      .prepare(
        `INSERT INTO user_group_usage_limits (group_id, ${LIMIT_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(group_id) DO UPDATE SET
           max_input_tokens = excluded.max_input_tokens,
           max_output_tokens = excluded.max_output_tokens,
           max_input_cache_tokens = excluded.max_input_cache_tokens,
           max_output_cache_tokens = excluded.max_output_cache_tokens,
           max_requests = excluded.max_requests,
           max_image_generation_requests = excluded.max_image_generation_requests,
           max_image_processing_requests = excluded.max_image_processing_requests`,
      )
      .run(groupId, ...limitValues(limits));
    return limits;
  }

  deleteGroupLimits(groupId: string): void {
    this.database.db.prepare('DELETE FROM user_group_usage_limits WHERE group_id = ?').run(groupId);
  }

  listGroupIdsForUser(username: string): string[] {
    const rows = this.database.db
      .prepare('SELECT group_id FROM user_group_members WHERE username = ? ORDER BY group_id COLLATE NOCASE')
      .all(username) as unknown as Array<{ group_id: string }>;
    return rows.map((row) => row.group_id);
  }

  usageForUser(username: string): UsageTotals {
    const row = this.database.db.prepare(`${USAGE_SQL} WHERE username = ?`).get(username) as unknown as UsageTotals;
    return { ...EMPTY_USAGE_TOTALS, ...row };
  }

  /** Summed over the group's current members; a member's requests count toward every group they belong to. */
  usageForGroup(groupId: string): UsageTotals {
    const row = this.database.db
      .prepare(
        `${USAGE_SQL} WHERE username IN (SELECT username FROM user_group_members WHERE group_id = ?)`,
      )
      .get(groupId) as unknown as UsageTotals;
    return { ...EMPTY_USAGE_TOTALS, ...row };
  }
}

function limitValues(limits: UsageLimits): Array<number | null> {
  return [
    limits.maxInputTokens,
    limits.maxOutputTokens,
    limits.maxInputCacheTokens,
    limits.maxOutputCacheTokens,
    limits.maxRequests,
    limits.maxImageGenerationRequests,
    limits.maxImageProcessingRequests,
  ];
}
