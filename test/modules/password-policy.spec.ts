import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  EMAIL_INVALID_MESSAGE,
  PASSWORD_POLICY_MESSAGE,
  PASSWORD_POLICY_REGEX,
  isPasswordPolicyValid,
} from '../../src/utils/password-policy';
import { SetPasswordDto } from '../../src/dto/auth/set-password.dto';
import { ResetPasswordDto } from '../../src/dto/auth/reset-password.dto';
import { LoginDto } from '../../src/dto/auth/login.dto';
import { CreateUserDto } from '../../src/dto/user/create-user.dto';
import { CreateTenantDto } from '../../src/dto/tenant/create-tenant.dto';
import { UserRole } from '../../src/types/enums/user-role.enum';
import { TEST_PASSWORD_PLAIN } from '../config/constants';

const messagesFor = async <T extends object>(
  cls: new () => T,
  plain: Record<string, unknown>,
  property: string,
): Promise<string[]> => {
  const errors = await validate(plainToInstance(cls, plain));
  const err = errors.find((e) => e.property === property);
  return err ? Object.values(err.constraints ?? {}) : [];
};

describe('password policy', () => {
  it.each([
    ['abcdefgh', false],
    ['12345678', false],
    ['abcd1234', false],
    ['abc!@#$%', false],
    ['1234!@#$', false],
    ['Abc12!x', false], // 7 karakter
    ['A'.repeat(126) + '1!', true], // 128 karakter
    ['A'.repeat(127) + '1!', false], // 129 karakter
    ['Abcd123!', true],
    ['a1!aaaaa', true],
    [TEST_PASSWORD_PLAIN, true],
  ])('%s → %s', (value, expected) => {
    expect(PASSWORD_POLICY_REGEX.test(value)).toBe(expected);
    expect(isPasswordPolicyValid(value)).toBe(expected);
  });

  it('non-string tidak valid', () => {
    expect(isPasswordPolicyValid(undefined)).toBe(false);
    expect(isPasswordPolicyValid(12345678)).toBe(false);
  });
});

describe('SetPasswordDto', () => {
  const token = 'a'.repeat(64);

  it('lolos untuk password kuat', async () => {
    expect(
      await messagesFor(
        SetPasswordDto,
        { token, password: 'Abcd123!' },
        'password',
      ),
    ).toEqual([]);
  });

  it.each(['abcdefgh', '12345678', 'abcd1234', 'abc!@#$%', 'Ab1!'])(
    'menolak %s dengan pesan kebijakan',
    async (password) => {
      expect(
        await messagesFor(SetPasswordDto, { token, password }, 'password'),
      ).toContain(PASSWORD_POLICY_MESSAGE);
    },
  );
});

describe('ResetPasswordDto', () => {
  it('lolos untuk password baru kuat', async () => {
    expect(
      await messagesFor(
        ResetPasswordDto,
        { currentPassword: 'oldpassword', newPassword: 'NewPass1!' },
        'newPassword',
      ),
    ).toEqual([]);
  });

  it('menolak password baru lemah', async () => {
    expect(
      await messagesFor(
        ResetPasswordDto,
        { currentPassword: 'oldpassword', newPassword: 'newpassword1' },
        'newPassword',
      ),
    ).toContain(PASSWORD_POLICY_MESSAGE);
  });

  it('password lama tidak dikenai kebijakan', async () => {
    expect(
      await messagesFor(
        ResetPasswordDto,
        { currentPassword: 'weak', newPassword: 'NewPass1!' },
        'currentPassword',
      ),
    ).toEqual([]);
  });
});

describe('CreateUserDto', () => {
  const base = {
    fullName: 'John Doe',
    email: '  John@Example.COM ',
    role: UserRole.VIEWER,
  };

  it('password opsional: tanpa password / string kosong tetap valid', async () => {
    expect(await messagesFor(CreateUserDto, base, 'password')).toEqual([]);
    expect(
      await messagesFor(
        CreateUserDto,
        { ...base, password: '   ' },
        'password',
      ),
    ).toEqual([]);
  });

  it('password diisi harus memenuhi kebijakan', async () => {
    expect(
      await messagesFor(
        CreateUserDto,
        { ...base, password: 'abcd1234' },
        'password',
      ),
    ).toContain(PASSWORD_POLICY_MESSAGE);
    expect(
      await messagesFor(
        CreateUserDto,
        { ...base, password: 'Abcd123!' },
        'password',
      ),
    ).toEqual([]);
  });

  it('email di-trim + lowercase dan divalidasi formatnya', async () => {
    const dto = plainToInstance(CreateUserDto, base);
    expect(dto.email).toBe('john@example.com');
    expect(await messagesFor(CreateUserDto, base, 'email')).toEqual([]);
    for (const email of ['abc', 'a b@x.com', 'a@b', 'a@b.c']) {
      expect(
        await messagesFor(CreateUserDto, { ...base, email }, 'email'),
      ).toContain(EMAIL_INVALID_MESSAGE);
    }
  });
});

describe('LoginDto', () => {
  it('password lama yang tidak memenuhi kebijakan tetap boleh login', async () => {
    expect(
      await messagesFor(
        LoginDto,
        { email: 'admin@agilix.com', password: 'abcdefgh' },
        'password',
      ),
    ).toEqual([]);
  });

  it('email tidak valid ditolak', async () => {
    expect(
      await messagesFor(
        LoginDto,
        { email: 'abc', password: 'abcdefgh' },
        'email',
      ),
    ).toContain(EMAIL_INVALID_MESSAGE);
  });
});

describe('CreateTenantDto', () => {
  it('ownerEmail tidak valid ditolak dengan pesan konsisten', async () => {
    expect(
      await messagesFor(
        CreateTenantDto,
        { ownerEmail: 'owner@x' },
        'ownerEmail',
      ),
    ).toContain(EMAIL_INVALID_MESSAGE);
    expect(
      await messagesFor(
        CreateTenantDto,
        { ownerEmail: ' Owner@Maju.co.id ' },
        'ownerEmail',
      ),
    ).toEqual([]);
  });
});
