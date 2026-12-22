import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { trim } from '../../utils/transform.util';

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
    description: 'Password baru (minimum 8 characters)',
    example: 'Password123!',
    minLength: 8,
    maxLength: 128,
  })
  @IsNotEmpty({ message: 'password is required' })
  @IsString({ message: 'password must be a string' })
  @MinLength(8, { message: 'password must be at least 8 characters' })
  @MaxLength(128, { message: 'password must not exceed 128 characters' })
  @Transform(({ value }) => trim(value))
  password: string;
}
