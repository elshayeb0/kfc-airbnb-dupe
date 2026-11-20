import { Transform, TransformFnParams, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Actor, AccountStatus, ProviderAssignment, Role, roles } from './actor';
import { Equals, IsEmail, IsIn, IsInt, IsMongoId, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
export class AccountListQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) @ValidateIf((_object: AccountListQueryDto, value: unknown): boolean => value !== undefined) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
  @ApiPropertyOptional() @ValidateIf((_object: AccountListQueryDto, value: unknown): boolean => value !== undefined) @IsString() keyword?: string;
  @ApiPropertyOptional({ enum: roles }) @ValidateIf((_object: AccountListQueryDto, value: unknown): boolean => value !== undefined) @IsIn(roles) role?: Role;
  @ApiPropertyOptional({ enum: ['Active', 'Suspended', 'Deactivated'] }) @ValidateIf((_object: AccountListQueryDto, value: unknown): boolean => value !== undefined) @IsIn(['Active', 'Suspended', 'Deactivated']) status?: AccountStatus;
}
export class ProfileUpdateDto {
  @ApiProperty({ maxLength: 100 }) @IsString() @MinLength(1) @MaxLength(100) @Matches(/\S/) name!: string;
  @ApiProperty({ nullable: true, type: String }) @ValidateIf((_object: ProfileUpdateDto, value: unknown): boolean => value !== null) @IsString() @Matches(/^\+?[0-9 ()-]{6,30}$/) phone!: string | null;
  @ApiProperty() @IsString() @Matches(/^[A-Z]{3}$/) preferredCurrency!: string;
}
export class UserProfileDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty() preferredCurrency!: string;
  @ApiProperty({ enum: roles }) role!: Role;
  @ApiProperty({ enum: ['Active', 'Suspended', 'Deactivated'] }) status!: AccountStatus;
  @ApiProperty() registeredAt!: Date;
}
export class AccountListItemDto extends UserProfileDto {}
export class AccountPageDto {
  @ApiProperty({ type: [AccountListItemDto] }) items!: AccountListItemDto[];
  @ApiProperty() page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: number;
  @ApiProperty() total!: number;
}
export class RegisterDto {
  @ApiProperty({ maxLength: 100 }) @IsString() @MinLength(1) @MaxLength(100) @Matches(/\S/) name!: string;
  @ApiProperty({ format: 'email' }) @Transform(({ value }: TransformFnParams): unknown => typeof value === 'string' ? value.trim() : value) @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty({ minLength: 8, maxLength: 128, writeOnly: true }) @IsString() @MinLength(8) @MaxLength(128) @Matches(/^(?=.*[A-Za-z])(?=.*\d)[\s\S]+$/) password!: string;
  @ApiProperty({ enum: [true] }) @Equals(true) consent!: true;
}
export class LoginDto {
  @ApiProperty({ format: 'email' }) @Transform(({ value }: TransformFnParams): unknown => typeof value === 'string' ? value.trim() : value) @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty({ writeOnly: true }) @IsString() @MinLength(1) @MaxLength(128) password!: string;
}
export class ChangePasswordDto {
  @ApiProperty({ writeOnly: true }) @IsString() @MinLength(1) @MaxLength(128) currentPassword!: string;
  @ApiProperty({ minLength: 8, maxLength: 128, writeOnly: true }) @IsString() @MinLength(8) @MaxLength(128) @Matches(/^(?=.*[A-Za-z])(?=.*\d)[\s\S]+$/) newPassword!: string;
}
export class TemporaryPasswordDto {
  @ApiProperty({ minLength: 8, maxLength: 128, writeOnly: true }) @IsString() @MinLength(8) @MaxLength(128) @Matches(/^(?=.*[A-Za-z])(?=.*\d)[\s\S]+$/) temporaryPassword!: string;
}
export class ModeratorCreateDto {
  @ApiProperty({ maxLength: 100 }) @IsString() @MinLength(1) @MaxLength(100) @Matches(/\S/) name!: string;
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty({ enum: ['AirlineModerator', 'HotelModerator'] }) @IsIn(['AirlineModerator', 'HotelModerator']) role!: 'AirlineModerator' | 'HotelModerator';
  @ApiProperty() @IsMongoId() providerId!: string;
  @ApiProperty({ writeOnly: true }) @IsString() @MinLength(8) @MaxLength(128) @Matches(/^(?=.*[A-Za-z])(?=.*\d)[\s\S]+$/) temporaryPassword!: string;
}
export class AccountProfileDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty() preferredCurrency!: string;
  @ApiProperty({ enum: roles }) role!: Role;
  @ApiProperty({ enum: ['Active', 'Suspended', 'Deactivated'] }) status!: AccountStatus;
  @ApiProperty() registeredAt!: Date;
}
export class EmptyBodyDto {}

/** ACC-12: explicit confirmation for self-deactivation. */
export class ConfirmedActionDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}

/** ACC-15/16: explicit confirmation and reason for an administrative status action. */
export class AccountStatusActionDto extends ConfirmedActionDto {
  @ApiProperty({ minLength: 1 }) @IsString() @MinLength(1) reason!: string;
}

export class ProviderAssignmentDto implements ProviderAssignment {
  @ApiProperty({ enum: ['Airline', 'Hotel'] }) kind!: 'Airline' | 'Hotel';
  @ApiProperty() providerId!: string;
}
export class ActorDto implements Actor {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: roles }) role!: Role;
  @ApiProperty({ enum: ['Active', 'Suspended', 'Deactivated'] }) status!: AccountStatus;
  @ApiProperty() preferredCurrency!: string;
  @ApiProperty({ type: ProviderAssignmentDto, nullable: true }) moderatorAssignment!: ProviderAssignment | null;
  @ApiProperty() mustChangePassword!: boolean;
}
