import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  ApplyTaskTemplateResult,
  ApprovalInbox,
  EngagementBudget,
  MyTaskItem,
  OneTimeTask,
  PickTimesheetEngagement,
  PickTimesheetTask,
  ReopenRequest,
  ReviewLinesResult,
  Scorecard,
  TaskTemplatesView,
  TeamCalendar,
  TimesheetDayView,
  TimesheetSettingsView,
  TsReport,
  TsReportFilters,
  WeekGrid,
} from '@hsdg/contracts';
import { CurrentPrincipal } from '../auth/auth.decorators';
import { rlsContextFromPrincipal, type Principal } from '../auth/principal';
import {
  AddTimesheetLineDto,
  ApplyTaskTemplateDto,
  ApprovalsQueryDto,
  ConvertLineDto,
  CopyDayDto,
  CreateOneTimeTaskDto,
  DayViewQueryDto,
  DecideReopenDto,
  OneTimeQueryDto,
  PickEngagementsQueryDto,
  RateEmployeeDto,
  RequestReopenDto,
  ReviewLinesDto,
  SaveWeekCellDto,
  ScorecardQueryDto,
  SetBudgetDto,
  SubmitDayDto,
  TsExportQueryDto,
  TsReportQueryDto,
  UpdateTimesheetLineDto,
  UpdateTimesheetSettingsDto,
  UpsertActivityCodeDto,
  UpsertTaskTemplateDto,
} from './dto/timesheet.dto';
import { TimesheetService } from './timesheet.service';
import { TimesheetReviewService } from './timesheet-review.service';
import { TimesheetSettingsService } from './timesheet-settings.service';
import { TimesheetReportsService } from './timesheet-reports.service';
import { TimesheetTemplatesService } from './timesheet-templates.service';

function filters(q: TsReportQueryDto): TsReportFilters {
  return {
    from: q.from,
    to: q.to,
    ...(q.officeId ? { officeId: q.officeId } : {}),
    ...(q.employeeId ? { employeeId: q.employeeId } : {}),
    ...(q.gradeId ? { gradeId: q.gradeId } : {}),
    ...(q.partnerId ? { partnerId: q.partnerId } : {}),
    ...(q.entityId ? { entityId: q.entityId } : {}),
    ...(q.engagementType ? { engagementType: q.engagementType } : {}),
  };
}

/**
 * The timesheet (see packages/contracts/src/timesheet.ts), in My attendance.
 * Everyone with an employee record keeps their own. Who sees and approves
 * whose is Row Level Security's: your reporting tree, the lines routed to
 * you, and the partners and HR the firm's.
 */
@ApiTags('timesheet')
@Controller('timesheet')
export class TimesheetController {
  constructor(
    private readonly ts: TimesheetService,
    private readonly review: TimesheetReviewService,
    private readonly settings: TimesheetSettingsService,
    private readonly reports: TimesheetReportsService,
    private readonly templates: TimesheetTemplatesService,
  ) {}

  // ── The day ─────────────────────────────────────────────────────────────

  @Get('day/:day')
  @ApiOperation({ summary: 'A day of the timesheet: lines, leave, checks, whether it can change' })
  day(
    @CurrentPrincipal() p: Principal,
    @Param('day') day: string,
    @Query() q: DayViewQueryDto,
  ): Promise<TimesheetDayView> {
    return this.ts.day(rlsContextFromPrincipal(p), day, q.employeeId);
  }

  @Post('day/:day/lines')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Add a line: engagement task or one-time task, activity, hours, place, note',
  })
  addLine(
    @CurrentPrincipal() p: Principal,
    @Param('day') day: string,
    @Body() dto: AddTimesheetLineDto,
  ): Promise<TimesheetDayView> {
    return this.ts.addLine(rlsContextFromPrincipal(p), day, dto);
  }

  @Patch('lines/:id')
  @ApiOperation({ summary: 'Change a draft or returned line' })
  updateLine(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTimesheetLineDto,
  ): Promise<TimesheetDayView> {
    return this.ts.updateLine(rlsContextFromPrincipal(p), id, dto);
  }

  @Delete('lines/:id')
  @ApiOperation({ summary: 'Take out a draft or returned line' })
  deleteLine(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TimesheetDayView> {
    return this.ts.deleteLine(rlsContextFromPrincipal(p), id);
  }

  @Post('lines/:id/convert')
  @HttpCode(200)
  @ApiOperation({ summary: 'Put a client ad hoc line onto an engagement' })
  convertLine(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConvertLineDto,
  ): Promise<TimesheetDayView> {
    return this.ts.convertLine(rlsContextFromPrincipal(p), id, dto);
  }

  @Post('day/:day/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Submit the day for approval' })
  submit(
    @CurrentPrincipal() p: Principal,
    @Param('day') day: string,
    @Body() dto: SubmitDayDto,
  ): Promise<TimesheetDayView> {
    return this.ts.submit(rlsContextFromPrincipal(p), day, dto);
  }

  @Post('day/:day/copy')
  @HttpCode(200)
  @ApiOperation({ summary: 'Copy the lines of an earlier day (default: the last one with lines)' })
  copy(
    @CurrentPrincipal() p: Principal,
    @Param('day') day: string,
    @Body() dto: CopyDayDto,
  ): Promise<TimesheetDayView> {
    return this.ts.copy(rlsContextFromPrincipal(p), day, dto);
  }

  @Post('day/:day/reopen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ask a partner to reopen a locked or approved day' })
  requestReopen(
    @CurrentPrincipal() p: Principal,
    @Param('day') day: string,
    @Body() dto: RequestReopenDto,
  ): Promise<ReopenRequest> {
    return this.ts.requestReopen(rlsContextFromPrincipal(p), day, dto);
  }

  @Get('reopen-requests/mine')
  myReopens(@CurrentPrincipal() p: Principal): Promise<ReopenRequest[]> {
    return this.ts.myReopens(rlsContextFromPrincipal(p));
  }

  @Delete('reopen-requests/:id')
  @HttpCode(204)
  async cancelReopen(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.ts.cancelReopen(rlsContextFromPrincipal(p), id);
  }

  // ── The week ────────────────────────────────────────────────────────────

  @Get('week/:day')
  @ApiOperation({ summary: 'The week (Monday–Sunday) holding the day, as a grid' })
  week(@CurrentPrincipal() p: Principal, @Param('day') day: string): Promise<WeekGrid> {
    return this.ts.week(rlsContextFromPrincipal(p), day);
  }

  @Put('week/cell')
  @ApiOperation({ summary: 'Set one cell of the week grid (0 takes the line out)' })
  saveWeekCell(@CurrentPrincipal() p: Principal, @Body() dto: SaveWeekCellDto): Promise<WeekGrid> {
    return this.ts.saveWeekCell(rlsContextFromPrincipal(p), dto);
  }

  // ── Tasks and pickers ───────────────────────────────────────────────────

  @Get('my-tasks')
  @ApiOperation({ summary: 'Open tasks assigned to you, and your one-time tasks' })
  myTasks(@CurrentPrincipal() p: Principal): Promise<MyTaskItem[]> {
    return this.ts.myTasks(rlsContextFromPrincipal(p));
  }

  @Get('pick/engagements')
  pickEngagements(
    @CurrentPrincipal() p: Principal,
    @Query() q: PickEngagementsQueryDto,
  ): Promise<PickTimesheetEngagement[]> {
    return this.ts.pickEngagements(rlsContextFromPrincipal(p), q.q);
  }

  @Get('pick/engagements/:id/tasks')
  pickTasks(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PickTimesheetTask[]> {
    return this.ts.pickTasks(rlsContextFromPrincipal(p), id);
  }

  @Get('one-time-tasks')
  oneTimeTasks(
    @CurrentPrincipal() p: Principal,
    @Query() q: OneTimeQueryDto,
  ): Promise<OneTimeTask[]> {
    return this.ts.oneTimeTasks(rlsContextFromPrincipal(p), q.all !== '1');
  }

  @Post('one-time-tasks')
  @ApiOperation({ summary: 'A one-time task of your own (internal, training, client ad hoc…)' })
  createOneTimeTask(
    @CurrentPrincipal() p: Principal,
    @Body() dto: CreateOneTimeTaskDto,
  ): Promise<OneTimeTask> {
    return this.ts.createOneTimeTask(rlsContextFromPrincipal(p), dto);
  }

  @Post('one-time-tasks/:id/close')
  @HttpCode(200)
  closeOneTimeTask(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<OneTimeTask> {
    return this.ts.setOneTimeStatus(rlsContextFromPrincipal(p), id, false);
  }

  @Post('one-time-tasks/:id/reopen')
  @HttpCode(200)
  reopenOneTimeTask(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<OneTimeTask> {
    return this.ts.setOneTimeStatus(rlsContextFromPrincipal(p), id, true);
  }

  // ── Approvals ───────────────────────────────────────────────────────────

  @Get('approvals')
  @ApiOperation({ summary: 'Lines waiting for you (partners and HR: scope=all for everyone’s)' })
  approvals(
    @CurrentPrincipal() p: Principal,
    @Query() q: ApprovalsQueryDto,
  ): Promise<ApprovalInbox> {
    return this.review.inbox(rlsContextFromPrincipal(p), q.scope ?? 'mine');
  }

  @Post('approvals/review')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve, return or write off lines, in bulk' })
  reviewLines(
    @CurrentPrincipal() p: Principal,
    @Body() dto: ReviewLinesDto,
  ): Promise<ReviewLinesResult> {
    return this.review.review(rlsContextFromPrincipal(p), dto);
  }

  @Post('reopen-requests/:id/decide')
  @HttpCode(200)
  decideReopen(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideReopenDto,
  ): Promise<ReopenRequest> {
    return this.review.decideReopen(rlsContextFromPrincipal(p), id, dto);
  }

  // ── Budgets ─────────────────────────────────────────────────────────────

  @Get('budgets/engagements/:id')
  @ApiOperation({ summary: 'An engagement’s budget and its tasks’, against hours logged' })
  budget(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<EngagementBudget> {
    return this.review.budget(rlsContextFromPrincipal(p), id);
  }

  @Put('budgets/engagements/:id')
  setEngagementBudget(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetBudgetDto,
  ): Promise<EngagementBudget> {
    return this.review.setBudget(rlsContextFromPrincipal(p), id, null, dto);
  }

  @Put('budgets/engagements/:id/tasks/:taskId')
  setTaskBudget(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: SetBudgetDto,
  ): Promise<EngagementBudget> {
    return this.review.setBudget(rlsContextFromPrincipal(p), id, taskId, dto);
  }

  @Post('budgets/engagements/:id/apply-template')
  @ApiOperation({ summary: 'Add a task template’s tasks (with budgets) to an engagement' })
  applyTemplate(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyTaskTemplateDto,
  ): Promise<ApplyTaskTemplateResult> {
    return this.templates.apply(rlsContextFromPrincipal(p), id, dto);
  }

  // ── Task templates ──────────────────────────────────────────────────────

  @Get('task-templates')
  @ApiOperation({ summary: 'Task templates by engagement type' })
  taskTemplates(@CurrentPrincipal() p: Principal): Promise<TaskTemplatesView> {
    return this.templates.view(rlsContextFromPrincipal(p));
  }

  @Put('task-templates')
  saveTaskTemplate(
    @CurrentPrincipal() p: Principal,
    @Body() dto: UpsertTaskTemplateDto,
  ): Promise<TaskTemplatesView> {
    return this.templates.upsert(rlsContextFromPrincipal(p), dto);
  }

  // ── Settings ────────────────────────────────────────────────────────────

  @Get('settings')
  getSettings(@CurrentPrincipal() p: Principal): Promise<TimesheetSettingsView> {
    return this.settings.get(rlsContextFromPrincipal(p));
  }

  @Patch('settings')
  @ApiOperation({ summary: 'The firm’s timesheet rules (HR, Managing Partner, admin)' })
  updateSettings(
    @CurrentPrincipal() p: Principal,
    @Body() dto: UpdateTimesheetSettingsDto,
  ): Promise<TimesheetSettingsView> {
    return this.settings.update(rlsContextFromPrincipal(p), dto);
  }

  @Put('activities')
  upsertActivity(
    @CurrentPrincipal() p: Principal,
    @Body() dto: UpsertActivityCodeDto,
  ): Promise<TimesheetSettingsView> {
    return this.settings.upsertActivity(rlsContextFromPrincipal(p), dto);
  }

  // ── Reports ─────────────────────────────────────────────────────────────

  @Get('team')
  @ApiOperation({ summary: 'The filing calendar of the people whose timesheets you read' })
  team(@CurrentPrincipal() p: Principal, @Query() q: TsReportQueryDto): Promise<TeamCalendar> {
    return this.reports.team(rlsContextFromPrincipal(p), filters(q));
  }

  @Get('scorecard')
  scorecard(@CurrentPrincipal() p: Principal, @Query() q: ScorecardQueryDto): Promise<Scorecard> {
    return this.reports.scorecard(rlsContextFromPrincipal(p), q.month, q.employeeId);
  }

  @Put('scorecard/:employeeId/rating')
  rate(
    @CurrentPrincipal() p: Principal,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: RateEmployeeDto,
  ): Promise<Scorecard> {
    return this.reports.rate(rlsContextFromPrincipal(p), employeeId, dto);
  }

  @Get('reports/:code')
  @ApiOperation({ summary: 'A timesheet report, R1–R14, over the people you see' })
  report(
    @CurrentPrincipal() p: Principal,
    @Param('code') code: string,
    @Query() q: TsReportQueryDto,
  ): Promise<TsReport> {
    return this.reports.report(rlsContextFromPrincipal(p), code.toUpperCase(), filters(q));
  }

  @Get('reports/:code/export')
  async exportReport(
    @CurrentPrincipal() p: Principal,
    @Param('code') code: string,
    @Query() q: TsExportQueryDto,
  ): Promise<StreamableFile> {
    const f = await this.reports.export(
      rlsContextFromPrincipal(p),
      code.toUpperCase(),
      filters(q),
      q.format,
    );
    const body = q.format === 'csv' ? Buffer.concat([Buffer.from('﻿', 'utf8'), f.body]) : f.body;
    return new StreamableFile(body, {
      type: f.contentType,
      disposition: `attachment; filename="${f.filename}"`,
    });
  }
}
