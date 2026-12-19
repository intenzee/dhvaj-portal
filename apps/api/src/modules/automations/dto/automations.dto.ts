import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';

export class SummaryDayQueryDto {
  @ApiPropertyOptional({ description: 'The day (YYYY-MM-DD, IST); today by default' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  day?: string;
}

export class SummaryWeekQueryDto {
  @ApiPropertyOptional({
    description: 'The Monday the week starts (YYYY-MM-DD); last week by default',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;
}
