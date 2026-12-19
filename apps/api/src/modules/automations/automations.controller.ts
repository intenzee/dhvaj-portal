import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PERMISSION,
  addDays,
  istDayOf,
  weekStartOf,
  type ClientFollowUp,
  type EngagementLetterRow,
  type LeaveHandover,
  type DaySummaryView,
  type WeekSummaryView,
} from '@hsdg/contracts';
import { CurrentPrincipal, RequirePermissions } from '../auth/auth.decorators';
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

  @Get('follow-ups')
  @ApiOperation({
    summary: 'AU-06: your open client follow-ups (WhatsApp at day 3, call at day 5)',
  })
  followUps(@CurrentPrincipal() principal: Principal): Promise<ClientFollowUp[]> {
    return this.automations.myFollowUps(rlsContextFromPrincipal(principal));
  }

  @Post('follow-ups/:id/done')
  @HttpCode(204)
  @ApiOperation({ summary: 'AU-06: mark your follow-up done (called / reminded)' })
  followUpDone(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    return this.automations.followUpDone(rlsContextFromPrincipal(principal), id);
  }

  @Get('leave-handovers')
  @ApiOperation({
    summary:
      'AU-08: approved leave of the people whose work you look after, with what falls due in it',
  })
  leaveHandovers(@CurrentPrincipal() principal: Principal): Promise<LeaveHandover[]> {
    return this.automations.leaveHandovers(
      rlsContextFromPrincipal(principal),
      istDayOf(new Date()),
    );
  }

  @Get('engagement-letters')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: 'AU-07: the engagement letter register — letters, validity and what is expiring',
  })
  engagementLetters(@CurrentPrincipal() principal: Principal): Promise<EngagementLetterRow[]> {
    return this.automations.engagementLetters(
      rlsContextFromPrincipal(principal),
      istDayOf(new Date()),
    );
  }

  private me(principal: Principal): string {
    if (!principal.employeeId) throw new BadRequestException('Only staff have summaries.');
    return principal.employeeId;
  }
}
