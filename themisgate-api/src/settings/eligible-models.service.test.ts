import { describe, expect, it } from 'vitest';

import { SettingsRepository } from '../store/settings.repository.js';
import { GatewayDatabase } from '../store/gateway-database.js';
import { UserModelsRepository } from '../store/user-models.repository.js';
import { ConfigService } from '@nestjs/config';
import { themisgateConfigKey } from '../config/themisgate.config.js';
import { EligibleModelsService } from './eligible-models.service.js';

function createService(): EligibleModelsService {
  const config = {
    getOrThrow: (key: string) => {
      if (key !== themisgateConfigKey) {
        throw new Error(key);
      }
      return { dbPath: ':memory:' };
    },
  } as ConfigService;
  const db = new GatewayDatabase(config);
  return new EligibleModelsService(new SettingsRepository(db), new UserModelsRepository(db));
}

describe('EligibleModelsService', () => {
  it('defaults to OpenCode Go models only', () => {
    const service = createService();
    expect(service.isEnabled('ocg-deepseek-4-1-free')).toBe(true);
    expect(service.isEnabled('or-openai/gpt-4o-mini')).toBe(false);
  });

  it('honors an explicit allowlist after save', () => {
    const service = createService();
    service.setEnabled(['or-openai/gpt-4o-mini']);
    expect(service.hasExplicitAllowlist()).toBe(true);
    expect(service.isEnabled('or-openai/gpt-4o-mini')).toBe(true);
    expect(service.isEnabled('ocg-deepseek-4-1-free')).toBe(false);
  });

  it('restricts users to an assigned subset of gateway-eligible models', () => {
    const service = createService();
    service.setEnabled(['ocg-deepseek-4-1-free', 'ocg-other-model', 'or-openai/gpt-4o-mini']);
    service.setUserEnabled('alice', ['ocg-deepseek-4-1-free']);
    expect(service.isEnabledForUser('alice', 'ocg-deepseek-4-1-free')).toBe(true);
    expect(service.isEnabledForUser('alice', 'ocg-other-model')).toBe(false);
    expect(service.isEnabledForUser('bob', 'ocg-other-model')).toBe(true);
  });
});
