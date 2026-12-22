import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { trim } from '../../utils/transform.util';
import {
  IsPasswordPolicy,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../utils/password-policy';

export class SetPasswordDto {
  @ApiProperty({
    description: 'Token undangan dari link email',
    example: '3f5c1e0b9a7d4c2e8f6a1b3d5c7e9f0a2b4d6c8e0f1a3b5c7d9e1f2a4b6c8d0e',
  })
  @IsNotEmpty({ message: 'token is required' })
  @IsString({ message: 'token must be a string' })
  @MaxLength(256, { message: 'token must not exceed 256 characters' })
  @Transform(({ value }) => trim(value))
  token: string;

  @ApiProperty({
    description:
      'Password baru: 8–128 karakter, wajib mengandung huruf, angka, dan simbol',
    example: 'Password123!',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
  })
  @IsNotEmpty({ message: 'password is required' })
  @IsString({ message: 'password must be a string' })
  @IsPasswordPolicy()
  @Transform(({ value }) => trim(value))
  password: string;
}
