import { beforeEach, describe, expect, it } from 'vitest';

import { GatewayDatabase } from './gateway-database.js';
import { RequestLogRepository } from './request-log.repository.js';
import { UNLIMITED_USAGE_LIMITS, UsageLimitsRepository } from './usage-limits.repository.js';
import { UserGroupsRepository } from './user-groups.repository.js';

const config = {
  getOrThrow: () => ({ dbPath: ':memory:' }),
};

function logInput(username: string, overrides: Partial<Parameters<RequestLogRepository['insert']>[0]> = {}) {
  return {
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    app: 'client',
    title: 'Hi',
    username,
    providerModel: 'opencode-go/glm-5',
    path: '/api/v1/chat/completions',
    sessionId: '',
    clientIp: '',
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    inputCacheTokens: 3,
    outputCacheTokens: 2,
    durationMs: 10,
    status: 200,
    imageGeneration: false,
    imageProcessing: false,
    requestJson: '{}',
    responseCapture: '{}',
    ...overrides,
  };
}

describe('UsageLimitsRepository', () => {
  let database: GatewayDatabase;
  let repository: UsageLimitsRepository;
  let logs: RequestLogRepository;

  beforeEach(() => {
    database = new GatewayDatabase(config as never);
    repository = new UsageLimitsRepository(database);
    logs = new RequestLogRepository(database);
  });

  it('defaults to unlimited and round-trips user limits', () => {
    expect(repository.getUserLimits('alice')).toEqual(UNLIMITED_USAGE_LIMITS);

    repository.setUserLimits('alice', { ...UNLIMITED_USAGE_LIMITS, maxInputTokens: 1000, maxRequests: 0 });
    expect(repository.getUserLimits('alice')).toMatchObject({ maxInputTokens: 1000, maxRequests: 0 });

    repository.setUserLimits('alice', { ...UNLIMITED_USAGE_LIMITS, maxOutputTokens: 7 });
    expect(repository.getUserLimits('alice')).toMatchObject({ maxInputTokens: null, maxOutputTokens: 7 });

    repository.deleteUserLimits('alice');
    expect(repository.getUserLimits('alice')).toEqual(UNLIMITED_USAGE_LIMITS);
  });

  it('sums usage per user including cache and image counters', () => {
    logs.insert(logInput('alice'));
    logs.insert(logInput('alice', { imageGeneration: true, imageProcessing: true }));
    logs.insert(logInput('bob'));

    expect(repository.usageForUser('alice')).toEqual({
      requests: 2,
      inputTokens: 20,
      outputTokens: 10,
      inputCacheTokens: 6,
      outputCacheTokens: 4,
      imageGenerationRequests: 1,
      imageProcessingRequests: 1,
    });
  });

  it('sums usage over current group members only', () => {
    const groups = new UserGroupsRepository(database);
    groups.insert({ id: 'dev', name: 'Dev', description: '', createdAt: '2026-01-01T00:00:00.000Z' });
    groups.setMembers('dev', ['alice', 'bob']);

    logs.insert(logInput('alice'));
    logs.insert(logInput('bob', { promptTokens: 90 }));
    logs.insert(logInput('carol', { promptTokens: 900 }));

    expect(repository.listGroupIdsForUser('alice')).toEqual(['dev']);
    expect(repository.usageForGroup('dev')).toMatchObject({ requests: 2, inputTokens: 100 });

    repository.setGroupLimits('dev', { ...UNLIMITED_USAGE_LIMITS, maxRequests: 3 });
    expect(repository.getGroupLimits('dev').maxRequests).toBe(3);

    groups.delete('dev');
    expect(repository.getGroupLimits('dev')).toEqual(UNLIMITED_USAGE_LIMITS);
    expect(repository.listGroupIdsForUser('alice')).toEqual([]);
  });
});
