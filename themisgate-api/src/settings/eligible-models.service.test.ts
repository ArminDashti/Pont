import { describe, expect, it } from 'vitest';

import { SettingsRepository } from '../store/settings.repository.js';
import { GatewayDatabase } from '../store/gateway-database.js';
import { UserGroupsRepository } from '../store/user-groups.repository.js';
import { UserModelsRepository } from '../store/user-models.repository.js';
import { ConfigService } from '@nestjs/config';
import { themisgateConfigKey } from '../config/themisgate.config.js';
import { EligibleModelsService } from './eligible-models.service.js';

function createService(): { service: EligibleModelsService; groups: UserGroupsRepository } {
  const config = {
    getOrThrow: (key: string) => {
      if (key !== themisgateConfigKey) {
        throw new Error(key);
      }
      return { dbPath: ':memory:' };
    },
  } as ConfigService;
  const db = new GatewayDatabase(config);
  const groups = new UserGroupsRepository(db);
  return {
    service: new EligibleModelsService(new SettingsRepository(db), new UserModelsRepository(db), groups),
    groups,
  };
}

describe('EligibleModelsService', () => {
  it('defaults to OpenCode Go models only', () => {
    const { service } = createService();
    expect(service.isEnabled('ocg-deepseek-4-1-free')).toBe(true);
    expect(service.isEnabled('or-openai/gpt-4o-mini')).toBe(false);
  });

  it('honors an explicit allowlist after save', () => {
    const { service } = createService();
    service.setEnabled(['or-openai/gpt-4o-mini']);
    expect(service.hasExplicitAllowlist()).toBe(true);
    expect(service.isEnabled('or-openai/gpt-4o-mini')).toBe(true);
    expect(service.isEnabled('ocg-deepseek-4-1-free')).toBe(false);
  });

  it('restricts users to an assigned subset of gateway-eligible models', () => {
    const { service } = createService();
    service.setEnabled(['ocg-deepseek-4-1-free', 'ocg-other-model', 'or-openai/gpt-4o-mini']);
    service.setUserEnabled('alice', ['ocg-deepseek-4-1-free']);
    expect(service.isEnabledForUser('alice', 'ocg-deepseek-4-1-free')).toBe(true);
    expect(service.isEnabledForUser('alice', 'ocg-other-model')).toBe(false);
    expect(service.isEnabledForUser('bob', 'ocg-other-model')).toBe(true);
  });

  it('adds group grants on top of a restricted user without widening past the gateway allowlist', () => {
    const { service, groups } = createService();
    service.setEnabled(['ocg-deepseek-4-1-free', 'ocg-other-model']);
    service.setUserEnabled('alice', ['ocg-deepseek-4-1-free']);
    groups.insert({ id: 'team', name: 'Team', description: '', createdAt: '2026-01-01T00:00:00.000Z' });
    groups.setMembers('team', ['alice']);
    groups.setModelIds('team', ['ocg-other-model', 'or-openai/gpt-4o-mini']);

    expect(service.isEnabledForUser('alice', 'ocg-other-model')).toBe(true);
    expect(service.isEnabledForUser('alice', 'or-openai/gpt-4o-mini')).toBe(false);
    // Carol has no direct restriction, so she keeps the inherit-all default either way.
    expect(service.isEnabledForUser('carol', 'ocg-other-model')).toBe(true);
    const rows = service.rowsForUserCatalog('alice', [
      { id: 'ocg-deepseek-4-1-free', providerId: 'opencode-go' },
      { id: 'ocg-other-model', providerId: 'opencode-go' },
    ]);
    expect(rows.map((row) => row.enabled)).toEqual([true, true]);
  });
});
