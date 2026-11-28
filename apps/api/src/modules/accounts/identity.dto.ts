import { ApiProperty } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/** ACC-02/ACC-07: an email token is 32 random bytes in base64url (43 characters). */
export const identityTokenPattern: RegExp = /^[A-Za-z0-9_-]{43}$/;

/** Catalog `TokenQuery` for GET /auth/verify-email. */
export class VerifyEmailQueryDto {
  @ApiProperty({ minLength: 43, maxLength: 43, description: 'Single-use token from the verification email' })
  @IsString() @Matches(identityTokenPattern, { message: 'token must be the 43-character code from the email' }) token!: string;
}

/** Catalog `EmailInput` for POST /auth/forgot-password. */
export class ForgotPasswordDto {
  @ApiProperty({ format: 'email' }) @Transform(({ value }: TransformFnParams): unknown => typeof value === 'string' ? value.trim() : value) @IsEmail() @MaxLength(254) email!: string;
}

/** Catalog `ResetPassword` for POST /auth/reset-password: the ACC-01 password rules apply to the new password. */
export class ResetPasswordDto {
  @ApiProperty({ minLength: 43, maxLength: 43, writeOnly: true })
  @IsString() @Matches(identityTokenPattern, { message: 'token must be the 43-character code from the email' }) token!: string;
  @ApiProperty({ minLength: 8, maxLength: 128, writeOnly: true })
  @IsString() @MinLength(8) @MaxLength(128) @Matches(/^(?=.*[A-Za-z])(?=.*\d)[\s\S]+$/, { message: 'newPassword needs at least one letter and one digit' }) newPassword!: string;
}

/** Catalog `Accepted`. */
export class AcceptedDto {
  @ApiProperty({ enum: [true] }) accepted!: true;
}
