import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { UserService } from '../../src/service/modules/users/user.service';
import { UserRepository } from '../../src/repositories/modules/user.repository';
import { AuditLogService } from '../../src/service/modules/audit-logs/audit-log.service';
import { UserInvitationService } from '../../src/service/modules/users/user-invitation.service';
import { AuditAction } from '../../src/types/enums/audit-action.enum';
import { CreateUserDto } from '../../src/dto/user/create-user.dto';
import { UpdateUserDto } from '../../src/dto/user/update-user.dto';
import { ListUsersQueryDto } from '../../src/dto/user/list-users-query.dto';
import { UserRole } from '../../src/types/enums/user-role.enum';
import { User } from '../../src/models/user.model';
import {
  SUPPORT_ADMIN_EMAIL,
  TEST_PASSWORD_PLAIN,
  TEST_USER_ID,
  TEST_USER_ID_2,
  TEST_USER_ID_NONEXISTENT,
} from '../config/constants';
import {
  buildPaginatedResult,
  buildUser,
  mockAuditLogService,
  mockConfigService,
  mockUserInvitationService,
  mockUserRepository,
} from '../config/functionUnitTest';

// ---------------------------------------------------------------------------
// Test Suite
// ---------------------------------------------------------------------------

describe('UserService', () => {
  let service: UserService;
  let repository: ReturnType<typeof mockUserRepository>;
  let auditLogService: ReturnType<typeof mockAuditLogService>;
  let invitationService: ReturnType<typeof mockUserInvitationService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        {
          provide: UserRepository,
          useFactory: mockUserRepository,
        },
        {
          provide: ConfigService,
          useFactory: mockConfigService,
        },
        {
          provide: AuditLogService,
          useFactory: mockAuditLogService,
        },
        {
          provide: UserInvitationService,
          useFactory: mockUserInvitationService,
        },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
    repository = module.get(UserRepository);
    auditLogService = module.get(AuditLogService);
    auditLogService.log.mockResolvedValue(undefined);
    invitationService = module.get(UserInvitationService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // findAll
  // -------------------------------------------------------------------------

  describe('findAll', () => {
    it('harus mengembalikan paginated result dari repository', async () => {
      const paginated = buildPaginatedResult([buildUser()]);
      repository.findAll.mockResolvedValue(paginated);

      const query: ListUsersQueryDto = { page: 1, limit: 10 };
      const result = await service.findAll(query);

      expect(repository.findAll).toHaveBeenCalledWith({
        page: 1,
        limit: 10,
        search: undefined,
        role: undefined,
        isActive: undefined,
      });
      expect(result).toEqual(paginated);
    });

    it('harus meneruskan filter search, role, isActive ke repository', async () => {
      repository.findAll.mockResolvedValue(buildPaginatedResult([]));

      const query: ListUsersQueryDto = {
        page: 2,
        limit: 5,
        search: 'finance',
        role: UserRole.FINANCE_ADMIN,
        isActive: true,
      };
      await service.findAll(query);

      expect(repository.findAll).toHaveBeenCalledWith({
        page: 2,
        limit: 5,
        search: 'finance',
        role: UserRole.FINANCE_ADMIN,
        isActive: true,
      });
    });

    it('harus menggunakan default page=1 dan limit=10 jika tidak disediakan', async () => {
      repository.findAll.mockResolvedValue(buildPaginatedResult([]));

      await service.findAll({});

      expect(repository.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, limit: 10 }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // findById
  // -------------------------------------------------------------------------

  describe('findById', () => {
    it('harus mengembalikan user jika ditemukan', async () => {
      const user = buildUser();
      repository.findById.mockResolvedValue(user);

      const result = await service.findById(TEST_USER_ID);

      expect(repository.findById).toHaveBeenCalledWith(TEST_USER_ID);
      expect(result).toEqual(user);
    });

    it('harus throw NotFoundException jika user tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(service.findById(TEST_USER_ID_NONEXISTENT)).rejects.toThrow(
        NotFoundException,
      );

      await expect(service.findById(TEST_USER_ID_NONEXISTENT)).rejects.toThrow(
        `User with id "${TEST_USER_ID_NONEXISTENT}" not found`,
      );
    });
  });

  // -------------------------------------------------------------------------
  // create
  // -------------------------------------------------------------------------

  describe('create', () => {
    const createDto: CreateUserDto = {
      fullName: 'New Admin',
      email: SUPPORT_ADMIN_EMAIL,
      password: TEST_PASSWORD_PLAIN,
      role: UserRole.SUPPORT_ADMIN,
    };

    it('harus menyimpan password sebagai bcrypt hash, bukan plaintext', async () => {
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockResolvedValue(buildUser());

      await service.create(createDto, TEST_USER_ID_2);

      const [createArg] = repository.create.mock.calls[0] as [
        Pick<User, 'passwordHash'>,
      ];

      expect(createArg.passwordHash).toBeDefined();
      expect(createArg.passwordHash).not.toBe(createDto.password);

      const isValid = await bcrypt.compare(
        TEST_PASSWORD_PLAIN,
        createArg.passwordHash,
      );
      expect(isValid).toBe(true);
    });

    it('dengan password: set passwordSetAt dan tidak mengirim undangan', async () => {
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockResolvedValue(buildUser());

      await service.create(createDto, TEST_USER_ID_2);

      const [createArg] = repository.create.mock.calls[0] as [Partial<User>];
      expect(createArg.passwordSetAt).toBeInstanceOf(Date);
      expect(invitationService.issue).not.toHaveBeenCalled();
    });

    it('tanpa password: passwordSetAt null, password acak, dan undangan dikirim', async () => {
      const { password: _omit, ...inviteDto } = createDto;
      void _omit;
      const savedUser = buildUser({ passwordSetAt: null });
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockResolvedValue(savedUser);

      const result = await service.create(inviteDto, TEST_USER_ID_2);

      const [createArg] = repository.create.mock.calls[0] as [Partial<User>];
      expect(createArg.passwordSetAt).toBeNull();
      expect(createArg.passwordHash).toMatch(/^\$2[aby]\$/);
      expect(createArg.isActive).toBe(true);
      expect(invitationService.issue).toHaveBeenCalledWith(savedUser);
      expect(result.passwordSetAt).toBeNull();
    });

    it('tanpa password: user tetap dibuat walau pengiriman undangan gagal', async () => {
      const { password: _omit, ...inviteDto } = createDto;
      void _omit;
      const savedUser = buildUser({ passwordSetAt: null });
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockResolvedValue(savedUser);
      invitationService.issue.mockRejectedValue(new Error('redis down'));

      await expect(service.create(inviteDto, TEST_USER_ID_2)).resolves.toBe(
        savedUser,
      );
    });

    it('harus throw ConflictException jika email sudah dipakai', async () => {
      repository.findByEmail.mockResolvedValue(
        buildUser({ email: createDto.email }),
      );

      await expect(service.create(createDto, TEST_USER_ID_2)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.create(createDto, TEST_USER_ID_2)).rejects.toThrow(
        `A user with email "${createDto.email}" already exists`,
      );
      expect(repository.create).not.toHaveBeenCalled();
    });

    it('harus throw ConflictException (bukan 500) jika insert bentrok unique email', async () => {
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockRejectedValue(
        Object.assign(new Error('duplicate key value'), { code: '23505' }),
      );

      await expect(service.create(createDto, TEST_USER_ID_2)).rejects.toThrow(
        ConflictException,
      );
    });

    it('harus meneruskan error database lain apa adanya', async () => {
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockRejectedValue(new Error('connection lost'));

      await expect(service.create(createDto, TEST_USER_ID_2)).rejects.toThrow(
        'connection lost',
      );
    });

    it('harus set isActive=true untuk user baru', async () => {
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockResolvedValue(buildUser());

      await service.create(createDto, TEST_USER_ID_2);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true }),
      );
    });

    it('harus mengembalikan user yang tersimpan', async () => {
      const savedUser = buildUser({
        fullName: createDto.fullName,
        email: createDto.email,
        role: createDto.role,
      });
      repository.findByEmail.mockResolvedValue(null);
      repository.create.mockResolvedValue(savedUser);

      const result = await service.create(createDto, TEST_USER_ID_2);

      expect(result).toEqual(savedUser);
    });
  });

  // -------------------------------------------------------------------------
  // resendInvitation
  // -------------------------------------------------------------------------

  describe('resendInvitation', () => {
    it('harus throw NotFoundException jika user tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.resendInvitation(TEST_USER_ID_NONEXISTENT, TEST_USER_ID_2),
      ).rejects.toThrow(NotFoundException);
      expect(invitationService.issue).not.toHaveBeenCalled();
    });

    it('harus throw BadRequestException jika user sudah mengatur password', async () => {
      repository.findById.mockResolvedValue(
        buildUser({ passwordSetAt: new Date() }),
      );

      await expect(
        service.resendInvitation(TEST_USER_ID, TEST_USER_ID_2),
      ).rejects.toThrow(
        new BadRequestException('User has already set a password'),
      );
      expect(invitationService.issue).not.toHaveBeenCalled();
    });

    it('harus menerbitkan undangan baru, audit log, dan mengembalikan expiresAt', async () => {
      const user = buildUser({ passwordSetAt: null });
      const expiresAt = new Date(Date.now() + 72 * 3600 * 1000);
      repository.findById.mockResolvedValue(user);
      invitationService.issue.mockResolvedValue({ expiresAt });

      const result = await service.resendInvitation(
        TEST_USER_ID,
        TEST_USER_ID_2,
      );

      expect(invitationService.issue).toHaveBeenCalledWith(user);
      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: TEST_USER_ID_2,
          action: AuditAction.USER_INVITATION_RESENT,
          targetId: TEST_USER_ID,
        }),
      );
      expect(result).toEqual({ expiresAt });
    });
  });

  // -------------------------------------------------------------------------
  // update
  // -------------------------------------------------------------------------

  describe('update', () => {
    it('harus mengupdate field yang diberikan dan mengembalikan user terupdate', async () => {
      const user = buildUser();
      const updateDto: UpdateUserDto = {
        fullName: 'Updated Name',
        role: UserRole.SUPER_ADMIN,
      };
      const updated = buildUser({
        fullName: 'Updated Name',
        role: UserRole.SUPER_ADMIN,
      });

      repository.findById.mockResolvedValue(user);
      repository.update.mockResolvedValue(updated);

      const result = await service.update(
        TEST_USER_ID,
        updateDto,
        TEST_USER_ID_2,
      );

      expect(repository.findById).toHaveBeenCalledWith(TEST_USER_ID);
      expect(repository.update).toHaveBeenCalledWith(TEST_USER_ID, {
        fullName: 'Updated Name',
        role: UserRole.SUPER_ADMIN,
      });
      expect(result).toEqual(updated);
    });

    it('harus throw NotFoundException jika user tidak ditemukan', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.update(
          TEST_USER_ID_NONEXISTENT,
          { fullName: 'X' },
          TEST_USER_ID_2,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(repository.update).not.toHaveBeenCalled();
    });

    it('harus tidak mengirim field undefined ke repository.update', async () => {
      const user = buildUser();
      repository.findById.mockResolvedValue(user);
      repository.update.mockResolvedValue(user);

      await service.update(
        TEST_USER_ID,
        { fullName: 'Only Name Change' },
        TEST_USER_ID_2,
      );

      expect(repository.update).toHaveBeenCalledWith(TEST_USER_ID, {
        fullName: 'Only Name Change',
      });
    });
  });

  // -------------------------------------------------------------------------
  // deactivate
  // -------------------------------------------------------------------------

  describe('deactivate', () => {
    it('harus set isActive=false dan mengembalikan user yang dinonaktifkan', async () => {
      repository.findById.mockResolvedValue(buildUser({ isActive: true }));
      repository.update.mockResolvedValue(buildUser({ isActive: false }));

      const result = await service.deactivate(TEST_USER_ID, TEST_USER_ID_2);

      expect(repository.update).toHaveBeenCalledWith(TEST_USER_ID, {
        isActive: false,
      });
      expect(result.isActive).toBe(false);
    });

    it('harus throw NotFoundException jika user tidak ditemukan', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.deactivate(TEST_USER_ID_NONEXISTENT, TEST_USER_ID_2),
      ).rejects.toThrow(NotFoundException);

      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // remove
  // -------------------------------------------------------------------------

  describe('remove', () => {
    it('harus memanggil softDelete dengan id yang benar', async () => {
      repository.findById.mockResolvedValue(buildUser());
      repository.softDelete.mockResolvedValue(undefined);

      await service.remove(TEST_USER_ID, TEST_USER_ID_2);

      expect(repository.findById).toHaveBeenCalledWith(TEST_USER_ID);
      expect(repository.softDelete).toHaveBeenCalledWith(TEST_USER_ID);
    });

    it('harus throw NotFoundException sebelum softDelete jika user tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.remove(TEST_USER_ID_NONEXISTENT, TEST_USER_ID_2),
      ).rejects.toThrow(NotFoundException);

      expect(repository.softDelete).not.toHaveBeenCalled();
    });
  });
});
