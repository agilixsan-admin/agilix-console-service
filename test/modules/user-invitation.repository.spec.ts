import { DataSource, Repository } from 'typeorm';
import { UserInvitationRepository } from '../../src/repositories/modules/user-invitation.repository';
import { UserInvitation } from '../../src/models/user-invitation.model';
import { User } from '../../src/models/user.model';
import { TEST_USER_ID } from '../config/constants';

const TEST_INVITATION_ID = 'c4c4c4c4-9999-4000-8000-c4c4c4c4c4c4';

interface RecordedUpdate {
  entity: unknown;
  set: Record<string, unknown>;
  where: string[];
}

/**
 * Query builder palsu yang merekam UPDATE yang dijalankan di dalam transaksi.
 * `affectedQueue` menentukan hasil `affected` tiap execute() secara berurutan.
 */
function buildFakeDataSource(affectedQueue: number[]) {
  const updates: RecordedUpdate[] = [];
  let rolledBack = false;

  const manager = {
    createQueryBuilder: () => {
      const rec: RecordedUpdate = { entity: null, set: {}, where: [] };
      const qb = {
        update: (entity: unknown) => {
          rec.entity = entity;
          return qb;
        },
        set: (values: Record<string, unknown>) => {
          rec.set = values;
          return qb;
        },
        where: (cond: string) => {
          rec.where.push(cond);
          return qb;
        },
        andWhere: (cond: string) => {
          rec.where.push(cond);
          return qb;
        },
        execute: () => {
          updates.push(rec);
          return Promise.resolve({ affected: affectedQueue.shift() ?? 0 });
        },
      };
      return qb;
    },
  };

  const dataSource = {
    transaction: async (cb: (m: typeof manager) => Promise<unknown>) => {
      try {
        return await cb(manager);
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    },
  } as unknown as DataSource;

  return { dataSource, updates, wasRolledBack: () => rolledBack };
}

describe('UserInvitationRepository.redeem', () => {
  const repo = {} as Repository<UserInvitation>;

  it('harus klaim undangan secara kondisional, set password user, dan batalkan undangan lain', async () => {
    const fake = buildFakeDataSource([1, 1, 0]);
    const repository = new UserInvitationRepository(repo, fake.dataSource);

    const result = await repository.redeem(
      TEST_INVITATION_ID,
      TEST_USER_ID,
      'hashed-password',
    );

    expect(result).toBe(true);
    expect(fake.updates).toHaveLength(3);

    const [claim, setUser, invalidateOthers] = fake.updates;
    expect(claim.entity).toBe(UserInvitation);
    expect(claim.where).toEqual(
      expect.arrayContaining(['used_at IS NULL', 'expires_at > now()']),
    );
    expect(setUser.entity).toBe(User);
    expect(setUser.set.passwordHash).toBe('hashed-password');
    expect(typeof setUser.set.passwordSetAt).toBe('function');
    expect(setUser.where).toEqual(
      expect.arrayContaining(['deleted_at IS NULL', 'is_active = true']),
    );
    expect(invalidateOthers.entity).toBe(UserInvitation);
    expect(invalidateOthers.where).toContain('used_at IS NULL');
  });

  it('harus return false tanpa update user jika undangan sudah dipakai / kedaluwarsa', async () => {
    const fake = buildFakeDataSource([0]);
    const repository = new UserInvitationRepository(repo, fake.dataSource);

    const result = await repository.redeem(
      TEST_INVITATION_ID,
      TEST_USER_ID,
      'hashed-password',
    );

    expect(result).toBe(false);
    expect(fake.updates).toHaveLength(1);
  });

  it('harus rollback dan return false jika user tidak aktif / sudah dihapus', async () => {
    const fake = buildFakeDataSource([1, 0]);
    const repository = new UserInvitationRepository(repo, fake.dataSource);

    const result = await repository.redeem(
      TEST_INVITATION_ID,
      TEST_USER_ID,
      'hashed-password',
    );

    expect(result).toBe(false);
    expect(fake.wasRolledBack()).toBe(true);
  });
});
