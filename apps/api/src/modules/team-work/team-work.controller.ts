import { Controller, Get, Param, ParseUUIDPipe, Query, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { TeamWorkList, TeamWorkPerson } from '@hsdg/contracts';
import { CurrentPrincipal } from '../auth/auth.decorators';
import { rlsContextFromPrincipal, type Principal } from '../auth/principal';
import { TeamWorkPersonQueryDto } from './dto/team-work.dto';
import { TeamWorkService } from './team-work.service';

/**
 * Change list 13 — Team work, for the Managing Partner, administrators,
 * partners and managers. The database decides who each caller may look up (403 for anyone else) and
 * gives work outside the caller's own engagements only as counts and hours.
 */
@ApiTags('team-work')
@Controller('team-work')
export class TeamWorkController {
  constructor(private readonly teamWork: TeamWorkService) {}

  @Get('people')
  @ApiOperation({ summary: 'One row per person you look after, most overdue first' })
  list(@CurrentPrincipal() principal: Principal): Promise<TeamWorkList> {
    return this.teamWork.list(rlsContextFromPrincipal(principal));
  }

  @Get('people/export')
  @ApiOperation({ summary: 'The same list as an Excel workbook (audited)' })
  async export(@CurrentPrincipal() principal: Principal): Promise<StreamableFile> {
    const f = await this.teamWork.workbook(rlsContextFromPrincipal(principal));
    return new StreamableFile(f.buffer, {
      type: f.type,
      disposition: `attachment; filename="${f.filename}"`,
      length: f.buffer.length,
    });
  }

  @Get('people/:employeeId')
  @ApiOperation({ summary: 'One person’s work for a week, month, quarter or financial year' })
  person(
    @CurrentPrincipal() principal: Principal,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() q: TeamWorkPersonQueryDto,
  ): Promise<TeamWorkPerson> {
    return this.teamWork.person(rlsContextFromPrincipal(principal), employeeId, q.period);
  }
}
