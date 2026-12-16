import { beforeEach, describe, expect, it } from 'vitest';

import { GatewayDatabase } from '../store/gateway-database.js';
import { RequestLogRepository } from '../store/request-log.repository.js';
import { UNLIMITED_USAGE_LIMITS, UsageLimitsRepository } from '../store/usage-limits.repository.js';
import { UserGroupsRepository } from '../store/user-groups.repository.js';
import { UsersRepository } from '../store/users.repository.js';
import { UsageLimitsService } from './usage-limits.service.js';

const config = {
  getOrThrow: () => ({ dbPath: ':memory:' }),
};
const TEXT = { generation: false, processing: false };

function makeService() {
  const database = new GatewayDatabase(config as never);
  const users = new UsersRepository(database);
  users.insert(
    {
      username: 'alice',
      email: 'alice@example.com',
      firstName: 'Alice',
      lastName: '',
      enabled: true,
      admin: false,
      gatewayApiKeyPrefix: '',
      timezone: 'UTC',
    },
    'hash',
    'keyhash',
    'prefix',
  );
  const groups = new UserGroupsRepository(database);
  groups.insert({ id: 'dev', name: 'Dev', description: '', createdAt: '2026-01-01T00:00:00.000Z' });
  const service = new UsageLimitsService(new UsageLimitsRepository(database), users, groups);
  const logs = new RequestLogRepository(database);
  return { service, groups, logs };
}

function log(logs: RequestLogRepository, username: string, overrides: Partial<Parameters<RequestLogRepository['insert']>[0]> = {}) {
  logs.insert({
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
    inputCacheTokens: 0,
    outputCacheTokens: 0,
    durationMs: 10,
    status: 200,
    requestJson: '{}',
    responseCapture: '{}',
    ...overrides,
  });
}

describe('UsageLimitsService', () => {
  beforeEach(() => {
    // Fresh in-memory database per test via makeService().
  });

  it('validates limit payloads', () => {
    const { service } = makeService();
    expect(() => service.setUserLimits('alice', { maxRequests: -1 })).toThrow(/non-negative/);
    expect(() => service.setUserLimits('alice', { maxRequests: 1.5 })).toThrow(/non-negative/);
    expect(() => service.setUserLimits('alice', 'nope')).toThrow(/JSON object/);
    expect(() => service.setUserLimits('ghost', {})).toThrow(/Unknown user/);
    expect(() => service.setGroupLimits('ghost', {})).toThrow(/Unknown group/);
    expect(service.setUserLimits('alice', { maxRequests: null }).maxRequests).toBeNull();
  });

  it('blocks once the user input-token cap is reached', () => {
    const { service, logs } = makeService();
    log(logs, 'alice', { promptTokens: 100 });
    service.setUserLimits('alice', { ...UNLIMITED_USAGE_LIMITS, maxInputTokens: 100 });

    expect(() => service.assertWithinLimits('alice', TEXT)).toThrow(/input tokens 100 \/ 100/);
  });

  it('checks group caps against summed member usage', () => {
    const { service, groups, logs } = makeService();
    groups.setMembers('dev', ['alice', 'bob']);
    log(logs, 'alice', { promptTokens: 60 });
    log(logs, 'bob', { promptTokens: 60 });
    service.setGroupLimits('dev', { ...UNLIMITED_USAGE_LIMITS, maxInputTokens: 100 });

    // Alice's own usage (60) is under the cap, but her group's (120) is not.
    expect(service.usageForUser('alice').inputTokens).toBe(60);
    expect(() => service.assertWithinLimits('alice', TEXT)).toThrow(/group "dev".*input tokens 120 \/ 100/);
  });

  it('only gates image requests with the image caps', () => {
    const { service, logs } = makeService();
    log(logs, 'alice', { imageProcessing: true });
    service.setUserLimits('alice', { ...UNLIMITED_USAGE_LIMITS, maxImageProcessingRequests: 1 });

    expect(() => service.assertWithinLimits('alice', { generation: false, processing: true })).toThrow(
      /image processing requests 1 \/ 1/,
    );
    expect(() => service.assertWithinLimits('alice', TEXT)).not.toThrow();
  });

  it('treats a zero request cap as a full block and separate cache counters independently', () => {
    const { service, logs } = makeService();
    service.setUserLimits('alice', { ...UNLIMITED_USAGE_LIMITS, maxRequests: 0 });
    expect(() => service.assertWithinLimits('alice', TEXT)).toThrow(/requests 0 \/ 0/);

    service.setUserLimits('alice', { ...UNLIMITED_USAGE_LIMITS, maxInputCacheTokens: 3 });
    log(logs, 'alice', { inputCacheTokens: 3, outputCacheTokens: 99 });
    expect(() => service.assertWithinLimits('alice', TEXT)).toThrow(/input cache tokens 3 \/ 3/);
  });
});
