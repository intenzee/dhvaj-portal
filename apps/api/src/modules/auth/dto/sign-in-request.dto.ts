import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsString, MaxLength } from 'class-validator';

/** Ask to be let in without a password. */
export class SignInRequestDto {
  @ApiProperty({ example: 'ravi.kumar@dhvaj.in' })
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

/** The asking browser proves the request is its own. */
export class CollectSignInDto {
  @ApiProperty({ description: 'The secret this browser was given when it asked.' })
  @IsString()
  @MaxLength(200)
  secret!: string;
}

export class ApprovalSignInDto {
  @ApiProperty({ description: 'Whether this person may sign in by approval.' })
  @IsBoolean()
  enabled!: boolean;
}
