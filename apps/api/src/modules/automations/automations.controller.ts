import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  addDays,
  istDayOf,
  weekStartOf,
  type DaySummaryView,
  type WeekSummaryView,
} from '@hsdg/contracts';
import { CurrentPrincipal } from '../auth/auth.decorators';
import { rlsContextFromPrincipal, type Principal } from '../auth/principal';
import { SummaryDayQueryDto, SummaryWeekQueryDto } from './dto/automations.dto';
import { AutomationsService } from './automations.service';

/**
 * AU-03 / AU-09: the day and week summaries the Managing Partner and partners
 * get, readable on demand. The database scopes them (403 for anyone else).
 */
@ApiTags('automations')
@Controller('automations')
export class AutomationsController {
  constructor(private readonly automations: AutomationsService) {}

  @Get('day-summary')
  @ApiOperation({ summary: 'Who did what on a day, in your Team work scope' })
  day(
    @CurrentPrincipal() principal: Principal,
    @Query() q: SummaryDayQueryDto,
  ): Promise<DaySummaryView> {
    const me = this.me(principal);
    return this.automations.daySummary(
      rlsContextFromPrincipal(principal),
      me,
      q.day ?? istDayOf(new Date()),
    );
  }

  @Get('week-summary')
  @ApiOperation({ summary: 'A week in numbers, in your scope' })
  week(
    @CurrentPrincipal() principal: Principal,
    @Query() q: SummaryWeekQueryDto,
  ): Promise<WeekSummaryView> {
    const me = this.me(principal);
    const from = q.from ?? addDays(weekStartOf(istDayOf(new Date())), -7);
    return this.automations.weekSummary(rlsContextFromPrincipal(principal), me, weekStartOf(from));
  }

  private me(principal: Principal): string {
    if (!principal.employeeId) throw new BadRequestException('Only staff have summaries.');
    return principal.employeeId;
  }
}
