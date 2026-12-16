import { Injectable, OnModuleInit } from '@nestjs/common';

import { generateGatewayApiKey, gatewayKeyPrefix, hashGatewayApiKey } from '../auth/gateway-api-key.js';
import { hashPassword } from '../settings/password.js';
import { SettingsRepository } from './settings.repository.js';
import { UsersRepository } from './users.repository.js';

/** Legacy seed created by older ThemisGate versions, migrated on startup. */
const LEGACY_ADMIN_EMAIL = 'admin@local.local';

const DEFAULT_ADMIN = {
  username: 'admin',
  email: 'admin@themisgate.local',
  password: 'admin@themisgate.local',
  firstName: 'ThemisGate',
  lastName: 'Admin',
} as const;

@Injectable()
export class BootstrapService implements OnModuleInit {
  constructor(
    private readonly users: UsersRepository,
    private readonly settings: SettingsRepository,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.migrateLegacyAdmin();
    if (this.users.count() > 0) {
      return;
    }
    const gatewayApiKey = generateGatewayApiKey();
    const passwordHash = await hashPassword(DEFAULT_ADMIN.password);
    this.users.insert(
      {
        username: DEFAULT_ADMIN.username,
        email: DEFAULT_ADMIN.email,
        firstName: DEFAULT_ADMIN.firstName,
        lastName: DEFAULT_ADMIN.lastName,
        enabled: true,
        admin: true,
        gatewayApiKeyPrefix: gatewayKeyPrefix(gatewayApiKey),
        timezone: 'UTC',
      },
      passwordHash,
      hashGatewayApiKey(gatewayApiKey),
      gatewayKeyPrefix(gatewayApiKey),
    );
    this.settings.set(`user.${DEFAULT_ADMIN.username}.gatewayApiKey`, gatewayApiKey);
    console.log(
      `[themisgate] Seeded admin user "${DEFAULT_ADMIN.username}" (${DEFAULT_ADMIN.email}). Gateway API key (save now): ${gatewayApiKey}`,
    );
  }

  /**
   * Point the seeded admin at the current identity. Password reset runs only for an
   * untouched legacy seed, so a customised admin password is never overwritten.
   */
  private async migrateLegacyAdmin(): Promise<void> {
    const admin = this.users.findByUsername(DEFAULT_ADMIN.username);
    if (!admin) {
      return;
    }
    const next = { ...admin };
    let changed = false;
    if (admin.email === LEGACY_ADMIN_EMAIL) {
      next.email = DEFAULT_ADMIN.email;
      this.users.setPasswordHash(admin.username, await hashPassword(DEFAULT_ADMIN.password));
      changed = true;
    }
    if (admin.firstName === 'admin' && admin.lastName === 'admin') {
      next.firstName = DEFAULT_ADMIN.firstName;
      next.lastName = DEFAULT_ADMIN.lastName;
      changed = true;
    }
    if (!changed) {
      return;
    }
    this.users.update(next);
    console.log(`[themisgate] Migrated legacy admin "${admin.username}" to ${next.email}.`);
  }
}
