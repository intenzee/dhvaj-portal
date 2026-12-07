import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { TEAM_WORK_PERIODS, type TeamWorkPeriod } from '@hsdg/contracts';

export class TeamWorkPersonQueryDto {
  @ApiPropertyOptional({ enum: TEAM_WORK_PERIODS, default: 'month' })
  @IsOptional()
  @IsIn(TEAM_WORK_PERIODS)
  period?: TeamWorkPeriod;
}
