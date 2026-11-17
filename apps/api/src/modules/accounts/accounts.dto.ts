import { Transform, TransformFnParams } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { Actor, AccountStatus, ProviderAssignment, Role, roles } from './actor';
import { Equals, IsEmail, IsIn, IsMongoId, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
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
