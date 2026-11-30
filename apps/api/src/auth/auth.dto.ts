import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  /** Email or phone number. */
  @IsString()
  @MaxLength(255)
  identifier: string;

  @IsString()
  @MaxLength(200)
  password: string;
}

export class UpdateProfileDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(32) phone?: string;
  @IsOptional() @IsString() @MaxLength(120) jobTitle?: string;
  @IsOptional() @IsIn(['ar', 'en']) locale?: 'ar' | 'en';
  @IsOptional() @IsString() @MaxLength(120) supplyContactName?: string;
  @IsOptional() @IsString() @MaxLength(32) supplyContactPhone?: string;
}

export class ChangePasswordDto {
  @IsString() @MaxLength(200) currentPassword: string;
  @IsString() @MinLength(10) @MaxLength(200) newPassword: string;
}

export class VerifyCodeDto {
  @IsUUID() challengeId: string;
  @IsString() @Matches(/^\s*\d{6}\s*$/) code: string;
  @IsOptional() @IsBoolean() trustDevice?: boolean;
}

export class TwoFactorDto {
  @IsBoolean() enabled: boolean;
  @IsString() @MaxLength(200) password: string;
}
