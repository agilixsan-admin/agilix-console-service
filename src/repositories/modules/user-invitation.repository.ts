import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import { UserInvitation } from '../../models/user-invitation.model';
import { User } from '../../models/user.model';

export interface CreateUserInvitationData {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

@Injectable()
export class UserInvitationRepository {
  constructor(
    @InjectRepository(UserInvitation)
    private readonly repo: Repository<UserInvitation>,
    private readonly dataSource: DataSource,
  ) {}

  async create(data: CreateUserInvitationData): Promise<UserInvitation> {
    const invitation = this.repo.create({ ...data, usedAt: null });
    return this.repo.save(invitation);
  }

  /**
   * Cari undangan berdasarkan hash token, beserta user-nya
   * (termasuk user yang sudah di-soft-delete agar service bisa menolaknya).
   */
  async findByTokenHash(tokenHash: string): Promise<UserInvitation | null> {
    return this.repo.findOne({
      where: { tokenHash },
      relations: { user: true },
      withDeleted: true,
    });
  }

  /** Tandai semua undangan user yang belum dipakai sebagai tidak berlaku. */
  async invalidateUnusedByUserId(userId: string): Promise<void> {
    await this.repo.update(
      { userId, usedAt: IsNull() },
      { usedAt: () => 'now()' },
    );
  }

  /**
   * Tukar undangan dengan password baru secara atomik:
   *   1. Klaim undangan (UPDATE ... WHERE used_at IS NULL AND expires_at > now())
   *      — hanya satu request yang bisa berhasil untuk token yang sama.
   *   2. Set password user (hanya jika user aktif & belum dihapus).
   *   3. Batalkan undangan lain milik user yang belum dipakai.
   * Mengembalikan false (dan rollback) jika salah satu langkah tidak berlaku.
   */
  async redeem(
    invitationId: string,
    userId: string,
    passwordHash: string,
  ): Promise<boolean> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const claimed = await manager
          .createQueryBuilder()
          .update(UserInvitation)
          .set({ usedAt: () => 'now()' })
          .where('id = :invitationId', { invitationId })
          .andWhere('user_id = :userId', { userId })
          .andWhere('used_at IS NULL')
          .andWhere('expires_at > now()')
          .execute();

        if (!claimed.affected) {
          return false;
        }

        const updatedUser = await manager
          .createQueryBuilder()
          .update(User)
          .set({ passwordHash, passwordSetAt: () => 'now()' })
          .where('id = :userId', { userId })
          .andWhere('deleted_at IS NULL')
          .andWhere('is_active = true')
          .execute();

        if (!updatedUser.affected) {
          // Rollback klaim undangan — user tidak valid.
          throw new RedeemAbortedError();
        }

        await manager
          .createQueryBuilder()
          .update(UserInvitation)
          .set({ usedAt: () => 'now()' })
          .where('user_id = :userId', { userId })
          .andWhere('used_at IS NULL')
          .execute();

        return true;
      });
    } catch (error) {
      if (error instanceof RedeemAbortedError) return false;
      throw error;
    }
  }
}

class RedeemAbortedError extends Error {}
