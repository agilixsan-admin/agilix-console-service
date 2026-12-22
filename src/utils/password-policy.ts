import { Matches, ValidationOptions } from 'class-validator';

/**
 * Kebijakan password untuk password yang DIPILIH user (set password,
 * create user dengan password, ganti password). Tidak dipakai untuk login
 * agar password lama tetap bisa masuk.
 *
 * Aturan: 8–128 karakter, minimal satu huruf, satu angka, dan satu simbol
 * (karakter apa pun selain huruf A–Z/a–z dan angka 0–9).
 * Harus identik dengan frontend (src/lib/validators.js).
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const PASSWORD_POLICY_REGEX =
  /^(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,128}$/;

export const PASSWORD_POLICY_MESSAGE =
  'Password minimal 8 karakter dan harus mengandung huruf, angka, dan simbol';

export const EMAIL_INVALID_MESSAGE = 'Format email tidak valid';

export const isPasswordPolicyValid = (value: unknown): boolean =>
  typeof value === 'string' && PASSWORD_POLICY_REGEX.test(value);

/** Decorator class-validator untuk kebijakan password. */
export const IsPasswordPolicy = (
  validationOptions?: ValidationOptions,
): PropertyDecorator =>
  Matches(PASSWORD_POLICY_REGEX, {
    message: PASSWORD_POLICY_MESSAGE,
    ...validationOptions,
  });
