import { beforeEach, describe, expect, it } from 'vitest';

import { GatewayDatabase } from './gateway-database.js';
import { UserGroupsRepository } from './user-groups.repository.js';

const config = {
  getOrThrow: () => ({ dbPath: ':memory:' }),
};

function group(id: string, name = id) {
  return { id, name, description: '', createdAt: '2026-01-01T00:00:00.000Z' };
}

describe('UserGroupsRepository', () => {
  let repository: UserGroupsRepository;

  beforeEach(() => {
    repository = new UserGroupsRepository(new GatewayDatabase(config as never));
  });

  it('round-trips groups, members and model grants', () => {
    repository.insert(group('dev-team', 'Dev Team'));
    repository.setMembers('dev-team', ['bob', 'alice', 'bob']);
    repository.setModelIds('dev-team', ['ocg-kimi-k3', 'ocg-kimi-k3']);

    expect(repository.list()).toMatchObject([{ id: 'dev-team', name: 'Dev Team', memberCount: 2 }]);
    expect(repository.listMemberUsernames('dev-team')).toEqual(['alice', 'bob']);
    expect(repository.listGroupsForUser('alice').map((row) => row.id)).toEqual(['dev-team']);
    expect(repository.listModelIds('dev-team')).toEqual(['ocg-kimi-k3']);
    expect(repository.hasModelAssignment('dev-team')).toBe(true);
    expect(repository.listModelIdsForUser('alice')).toEqual(['ocg-kimi-k3']);
    expect(repository.listModelIdsForUser('carol')).toEqual([]);
  });

  it('replacing members and models clears the previous rows', () => {
    repository.insert(group('dev-team'));
    repository.setMembers('dev-team', ['alice']);
    repository.setModelIds('dev-team', ['ocg-a']);

    expect(repository.setMembers('dev-team', [])).toEqual([]);
    expect(repository.setModelIds('dev-team', [])).toEqual([]);
    expect(repository.findById('dev-team')?.memberCount).toBe(0);
    expect(repository.hasModelAssignment('dev-team')).toBe(false);
  });

  it('deleting a group removes its members and grants', () => {
    repository.insert(group('dev-team'));
    repository.setMembers('dev-team', ['alice']);
    repository.setModelIds('dev-team', ['ocg-a']);

    repository.delete('dev-team');

    expect(repository.list()).toEqual([]);
    expect(repository.listMemberUsernames('dev-team')).toEqual([]);
    expect(repository.listModelIdsForUser('alice')).toEqual([]);
  });

  it('unions model grants across every group a user belongs to', () => {
    repository.insert(group('a'));
    repository.insert(group('b'));
    repository.setMembers('a', ['alice']);
    repository.setMembers('b', ['alice']);
    repository.setModelIds('a', ['ocg-a']);
    repository.setModelIds('b', ['ocg-b', 'ocg-a']);

    expect(repository.listModelIdsForUser('alice')).toEqual(['ocg-a', 'ocg-b']);
  });
});
