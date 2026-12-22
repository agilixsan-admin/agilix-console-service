import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRole } from '../../types/enums/user-role.enum';
import { trim, trimLower } from '../../utils/transform.util';
import {
  EMAIL_INVALID_MESSAGE,
  IsPasswordPolicy,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../utils/password-policy';

export class CreateUserDto {
  @ApiProperty({
    description: 'Full name of the user',
    example: 'John Doe',
    maxLength: 255,
  })
  @IsNotEmpty({ message: 'fullName is required' })
  @IsString({ message: 'fullName must be a string' })
  @MaxLength(255, { message: 'fullName must not exceed 255 characters' })
  @Transform(({ value }) => trim(value))
  fullName: string;

  @ApiProperty({
    description: 'Unique email address for login',
    example: 'john@example.com',
    format: 'email',
  })
  @IsNotEmpty({ message: 'email is required' })
  @IsEmail({}, { message: EMAIL_INVALID_MESSAGE })
  @MaxLength(255, { message: 'email must not exceed 255 characters' })
  @Transform(({ value }) => trimLower(value))
  email: string;

  @ApiPropertyOptional({
    description:
      'Password (8–128 karakter, wajib huruf, angka, dan simbol). Jika dikosongkan, user menerima email undangan untuk mengatur password sendiri.',
    example: 'Password123!',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
  })
  @IsOptional()
  @IsString({ message: 'password must be a string' })
  @IsPasswordPolicy()
  // String kosong diperlakukan sama dengan tidak diisi (alur undangan)
  @Transform(({ value }) => {
    const trimmed = trim(value);
    return trimmed === '' ? undefined : trimmed;
  })
  password?: string;

  @ApiProperty({
    description: 'User role',
    example: UserRole.VIEWER,
    enum: UserRole,
  })
  @IsNotEmpty({ message: 'role is required' })
  @IsEnum(UserRole, {
    message: `role must be one of: ${Object.values(UserRole).join(', ')}`,
  })
  role: UserRole;
}
