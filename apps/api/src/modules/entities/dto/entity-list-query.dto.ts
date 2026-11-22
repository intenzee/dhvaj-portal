import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches } from 'class-validator';
import {
  ENTITY_STATUSES,
  MISSING_FILTERS,
  type EntityStatus,
  type MissingFilter,
  type WorkSection,
} from '@hsdg/contracts';
import { PaginationQueryDto } from '../../../common/pagination/pagination.dto';
import { SectionQuery } from '../../../common/sections';

/** Pagination + filters for GET /entities (all params whitelisted). */
export class EntityListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ENTITY_STATUSES })
  @IsOptional()
  @IsIn(ENTITY_STATUSES)
  status?: EntityStatus;

  @ApiPropertyOptional({ description: 'Entity type slug filter.' })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({ description: 'Home office code filter.' })
  @IsOptional()
  @IsString()
  office?: string;

  @ApiPropertyOptional({ description: 'Free-text search over name / code / PAN.' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    enum: MISSING_FILTERS,
    description:
      'Master data: "any" — something missing; "none" — nothing missing; or one missing item (pan, registrations, …).',
  })
  @IsOptional()
  @IsIn(MISSING_FILTERS)
  missing?: MissingFilter;

  /** Clients with a live engagement in any of these sections (GST, Statutory Audit, …). */
  @SectionQuery()
  section?: WorkSection[];

  @ApiPropertyOptional({ description: "CM-8: a team id, 'none' (no team) or 'mine'." })
  @IsOptional()
  @Matches(/^(none|mine|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
  team?: string;

  @ApiPropertyOptional({
    enum: ['partner', 'manager', 'any'],
    description: 'RBAC-1: clients I am partner of, manager of, or either.',
  })
  @IsOptional()
  @IsIn(['partner', 'manager', 'any'])
  mine?: 'partner' | 'manager' | 'any';

  @ApiPropertyOptional({ format: 'uuid', description: "RBAC-1: this partner's clients." })
  @IsOptional()
  @IsUUID()
  clientPartnerId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: "RBAC-1: this manager's clients." })
  @IsOptional()
  @IsUUID()
  clientManagerId?: string;

  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description: 'RBAC-1: clients with no partner yet.',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  noPartner?: 'true' | 'false';
}
