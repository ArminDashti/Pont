import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import type { ImageRequestUsage } from '../gateway/image-request.js';
import {
  UNLIMITED_USAGE_LIMITS,
  UsageLimitsRepository,
  type UsageLimits,
  type UsageTotals,
} from '../store/usage-limits.repository.js';
import { UserGroupsRepository } from '../store/user-groups.repository.js';
import { UsersRepository } from '../store/users.repository.js';

const LIMIT_FIELDS: Array<keyof UsageLimits> = [
  'maxInputTokens',
  'maxOutputTokens',
  'maxInputCacheTokens',
  'maxOutputCacheTokens',
  'maxRequests',
  'maxImageGenerationRequests',
  'maxImageProcessingRequests',
];

const COUNTER_FIELDS: Array<{ limit: keyof UsageLimits; usage: keyof UsageTotals; label: string }> = [
  { limit: 'maxInputTokens', usage: 'inputTokens', label: 'input tokens' },
  { limit: 'maxOutputTokens', usage: 'outputTokens', label: 'output tokens' },
  { limit: 'maxInputCacheTokens', usage: 'inputCacheTokens', label: 'input cache tokens' },
  { limit: 'maxOutputCacheTokens', usage: 'outputCacheTokens', label: 'output cache tokens' },
  { limit: 'maxRequests', usage: 'requests', label: 'requests' },
];

@Injectable()
export class UsageLimitsService {
  constructor(
    private readonly limits: UsageLimitsRepository,
    private readonly users: UsersRepository,
    private readonly groups: UserGroupsRepository,
  ) {}

  limitsForUser(username: string): UsageLimits {
    return this.limits.getUserLimits(username);
  }

  limitsForGroup(groupId: string): UsageLimits {
    return this.limits.getGroupLimits(groupId);
  }

  usageForUser(username: string): UsageTotals {
    return this.limits.usageForUser(username);
  }

  usageForGroup(groupId: string): UsageTotals {
    return this.limits.usageForGroup(groupId);
  }

  setUserLimits(username: string, body: unknown): UsageLimits {
    if (!this.users.findByUsername(username)) {
      throw new NotFoundException(`Unknown user "${username}"`);
    }
    return this.limits.setUserLimits(username, this.parseLimits(body));
  }

  setGroupLimits(groupId: string, body: unknown): UsageLimits {
    if (!this.groups.findById(groupId)) {
      throw new NotFoundException(`Unknown group "${groupId}"`);
    }
    return this.limits.setGroupLimits(groupId, this.parseLimits(body));
  }

  /**
   * Rejects the request when any applicable cap is already reached. User limits are checked
   * against the user's own usage and each group limit against the summed usage of that group's
   * members, so the most restrictive applicable cap wins. Image caps only gate requests that
   * actually generate/process images.
   */
  assertWithinLimits(username: string, image: ImageRequestUsage): void {
    const scopes: Array<{ label: string; limits: UsageLimits; usage: UsageTotals }> = [
      {
        label: `user "${username}"`,
        limits: this.limits.getUserLimits(username),
        usage: this.limits.usageForUser(username),
      },
      ...this.limits.listGroupIdsForUser(username).map((groupId) => ({
        label: `group "${groupId}"`,
        limits: this.limits.getGroupLimits(groupId),
        usage: this.limits.usageForGroup(groupId),
      })),
    ];

    for (const scope of scopes) {
      for (const counter of COUNTER_FIELDS) {
        this.assertNotExceeded(scope, counter.limit, counter.usage, counter.label);
      }
      if (image.generation) {
        this.assertNotExceeded(
          scope,
          'maxImageGenerationRequests',
          'imageGenerationRequests',
          'image generation requests',
        );
      }
      if (image.processing) {
        this.assertNotExceeded(
          scope,
          'maxImageProcessingRequests',
          'imageProcessingRequests',
          'image processing requests',
        );
      }
    }
  }

  private assertNotExceeded(
    scope: { label: string; limits: UsageLimits; usage: UsageTotals },
    limitField: keyof UsageLimits,
    usageField: keyof UsageTotals,
    label: string,
  ): void {
    const limit = scope.limits[limitField];
    if (limit === null || scope.usage[usageField] < limit) {
      return;
    }
    throw new HttpException(
      `Usage limit exceeded for ${scope.label}: ${label} ${scope.usage[usageField]} / ${limit}`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private parseLimits(body: unknown): UsageLimits {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new BadRequestException('Body must be a JSON object');
    }
    const record = body as Record<string, unknown>;
    const limits: UsageLimits = { ...UNLIMITED_USAGE_LIMITS };
    for (const field of LIMIT_FIELDS) {
      const raw = record[field];
      if (raw === undefined || raw === null) {
        continue;
      }
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > Number.MAX_SAFE_INTEGER) {
        throw new BadRequestException(`"${field}" must be a non-negative integer or null`);
      }
      limits[field] = raw;
    }
    return limits;
  }
}
