import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { BULK_ENGAGEMENT_PEOPLE_MAX, TEAM_ROLES, type TeamRole } from '@hsdg/contracts';

export class ReassignPartnerDto {
  @ApiProperty({ description: 'New Engagement Partner employee id.' })
  @IsUUID()
  engagementPartnerEmployeeId!: string;

  @ApiPropertyOptional({ description: 'Reason for the change (recorded in the audit trail).' })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional({
    description: 'Expected current version for optimistic concurrency (stale ⇒ 409).',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  version?: number;
}

export class ReassignManagerDto {
  @ApiProperty({ description: 'New Engagement Manager employee id.' })
  @IsUUID()
  engagementManagerEmployeeId!: string;

  @ApiPropertyOptional({ description: 'Reason for the change (recorded in the audit trail).' })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional({
    description: 'Expected current version for optimistic concurrency (stale ⇒ 409).',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  version?: number;
}

export class AssignTeamMemberDto {
  @ApiProperty({ description: 'Employee id to assign.' })
  @IsUUID()
  employeeId!: string;

  @ApiPropertyOptional({ enum: TEAM_ROLES, default: 'member' })
  @IsOptional()
  @IsIn(TEAM_ROLES)
  roleOnEngagement?: TeamRole;
}

/** RBAC-2 · PATCH /engagements/:id/team/:employeeId */
export class UpdateTeamMemberDto {
  @ApiProperty({ enum: TEAM_ROLES })
  @IsIn(TEAM_ROLES)
  roleOnEngagement!: TeamRole;
}

/** RBAC-2 · One person to add to each engagement's team. */
export class BulkTeamMemberDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  employeeId!: string;

  @ApiPropertyOptional({ enum: TEAM_ROLES, default: 'member' })
  @IsOptional()
  @IsIn(TEAM_ROLES)
  roleOnEngagement?: TeamRole;
}

/** RBAC-2 · POST /engagements/people/bulk */
export class BulkEngagementPeopleDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BULK_ENGAGEMENT_PEOPLE_MAX)
  @IsUUID('all', { each: true })
  engagementIds!: string[];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  engagementPartnerId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  engagementManagerId?: string;

  @ApiPropertyOptional({ type: [BulkTeamMemberDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => BulkTeamMemberDto)
  addMembers?: BulkTeamMemberDto[];

  @ApiPropertyOptional({ description: 'Recorded on the audit trail with each change.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
