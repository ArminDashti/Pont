import { beforeEach, describe, expect, it } from 'vitest';

import { GatewayDatabase } from '../store/gateway-database.js';
import { UserGroupsRepository } from '../store/user-groups.repository.js';
import { UsersRepository } from '../store/users.repository.js';
import { UserGroupsService } from './user-groups.service.js';

const config = {
  getOrThrow: () => ({ dbPath: ':memory:' }),
};

describe('UserGroupsService', () => {
  let service: UserGroupsService;
  let users: UsersRepository;

  beforeEach(() => {
    const database = new GatewayDatabase(config as never);
    users = new UsersRepository(database);
    service = new UserGroupsService(new UserGroupsRepository(database), users);
    users.insert(
      {
        username: 'alice',
        email: '',
        firstName: 'A',
        lastName: '',
        enabled: true,
        admin: false,
        gatewayApiKeyPrefix: '',
        timezone: 'UTC',
      },
      'hash',
      'key-hash',
      '',
    );
  });

  it('creates a slugified group with members and models', () => {
    const group = service.create({
      name: 'Dev Team!',
      description: 'Builders',
      usernames: ['alice'],
      modelIds: ['ocg-kimi-k3'],
    });
    expect(group).toMatchObject({
      id: 'dev-team',
      name: 'Dev Team!',
      description: 'Builders',
      memberCount: 1,
      usernames: ['alice'],
      modelIds: ['ocg-kimi-k3'],
    });
  });

  it('rejects duplicate slugs and unknown members', () => {
    service.create({ name: 'Dev Team' });
    expect(() => service.create({ name: 'dev team' })).toThrow(/already exists/);
    expect(() => service.create({ name: 'Other', usernames: ['ghost'] })).toThrow(/Unknown user "ghost"/);
  });

  it('updates the profile without changing the slug', () => {
    service.create({ name: 'Dev Team', description: 'old' });
    expect(service.update('dev-team', { name: 'Builders', description: 'new' })).toMatchObject({
      id: 'dev-team',
      name: 'Builders',
      description: 'new',
    });
  });

  it('deleting a user removes the membership but keeps the group', () => {
    service.create({ name: 'Dev Team', usernames: ['alice'] });
    users.delete('alice');
    expect(service.find('dev-team').usernames).toEqual([]);
  });
});
