import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
} from 'class-validator';

/** PATCH /entities/:id/leads — omit a field to leave it, null to clear it. */
export class UpdateClientLeadsDto {
  @ApiProperty({ description: "The client's version." })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  clientPartnerId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  clientManagerId?: string | null;
}

/** POST /entities/leads/bulk — give these clients to this partner and/or manager. */
export class BulkClientLeadsDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  entityIds!: string[];

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  clientPartnerId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  clientManagerId?: string | null;
}

/** GET /entities/lead-candidates?role= */
export class ClientLeadCandidatesQueryDto {
  @ApiProperty({ enum: ['partner', 'manager'] })
  @IsIn(['partner', 'manager'])
  role!: 'partner' | 'manager';
}
