import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString } from 'class-validator';
import { trim } from '../../utils/transform.util';
import {
  IsPasswordPolicy,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../utils/password-policy';

export class ResetPasswordDto {
  @ApiProperty({
    example: 'OldSecretPass123!',
    description: 'Password lama milik user yang sedang login',
  })
  @IsString()
  @IsNotEmpty()
  currentPassword: string;

  @ApiProperty({
    example: 'NewSecretPass123!',
    description:
      'Password baru: 8–128 karakter, wajib mengandung huruf, angka, dan simbol',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @IsPasswordPolicy()
  // Login men-trim password, jadi password baru juga di-trim agar tetap bisa dipakai login
  @Transform(({ value }) => trim(value))
  newPassword: string;
}
