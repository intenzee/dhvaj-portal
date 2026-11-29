import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  ONE_TIME_CATEGORIES,
  TS_REPORT_CODES,
  WORK_LOCATIONS,
  type KpiKey,
  type OneTimeCategory,
  type TimesheetReminderSettings,
  type WorkLocation,
} from '@hsdg/contracts';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const KINDS = ['engagement', 'one_time'] as const;

export class AddTimesheetLineDto {
  @ApiProperty({ enum: KINDS })
  @IsIn(KINDS)
  kind!: 'engagement' | 'one_time';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  engagementId?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  taskId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  oneTimeTaskId?: string;

  @ApiProperty()
  @IsString()
  @MaxLength(40)
  activityCode!: string;

  @ApiProperty({ description: 'Quarter hours, as minutes (15 … 720).' })
  @IsInt()
  @Min(15)
  @Max(720)
  minutes!: number;

  @ApiProperty({ enum: WORK_LOCATIONS })
  @IsIn(WORK_LOCATIONS)
  location!: WorkLocation;

  @ApiProperty()
  @IsString()
  @MaxLength(1000)
  note!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  merge?: boolean;
}

export class UpdateTimesheetLineDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  activityCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(720)
  minutes?: number;

  @ApiPropertyOptional({ enum: WORK_LOCATIONS })
  @IsOptional()
  @IsIn(WORK_LOCATIONS)
  location?: WorkLocation;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  version!: number;
}

export class SubmitDayDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  shortfallReason?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  longDayNote?: string | null;
}

export class CopyDayDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DAY)
  fromDay?: string;
}

export class SaveWeekCellDto {
  @ApiProperty()
  @Matches(DAY)
  day!: string;

  @ApiProperty({ enum: KINDS })
  @IsIn(KINDS)
  kind!: 'engagement' | 'one_time';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  engagementId?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  taskId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  oneTimeTaskId?: string;

  @ApiProperty()
  @IsString()
  @MaxLength(40)
  activityCode!: string;

  @ApiProperty({ description: 'Minutes; 0 takes the line out.' })
  @IsInt()
  @Min(0)
  @Max(720)
  minutes!: number;

  @ApiProperty({ enum: WORK_LOCATIONS })
  @IsIn(WORK_LOCATIONS)
  location!: WorkLocation;

  @ApiProperty()
  @IsString()
  @MaxLength(1000)
  note!: string;
}

export class CreateOneTimeTaskDto {
  @ApiProperty()
  @IsString()
  @MaxLength(200)
  title!: string;

  @ApiProperty({ enum: ONE_TIME_CATEGORIES })
  @IsIn(ONE_TIME_CATEGORIES)
  category!: OneTimeCategory;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  entityId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  approverEmployeeId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(DAY)
  dueDate?: string | null;
}

export class RequestReopenDto {
  @ApiProperty()
  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class ConvertLineDto {
  @ApiProperty()
  @IsUUID()
  engagementId!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  taskId?: string | null;
}

export class LineDecisionDto {
  @ApiProperty()
  @IsUUID()
  lineId!: string;

  @ApiProperty({ enum: ['approve', 'return'] })
  @IsIn(['approve', 'return'])
  action!: 'approve' | 'return';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  writeOffReason?: string;
}

export class ReviewLinesDto {
  @ApiProperty({ type: [LineDecisionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => LineDecisionDto)
  decisions!: LineDecisionDto[];
}

export class DecideReopenDto {
  @ApiProperty()
  @IsBoolean()
  approve!: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class SetBudgetDto {
  @ApiProperty({ nullable: true, description: 'Hours; null clears it.' })
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000)
  budgetHours!: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  activityCode?: string | null;
}

export class TaskTemplateItemDto {
  @ApiProperty() @IsString() @MaxLength(200) title!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  activityCode?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Hours (quarter-hours).' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000)
  budgetHours?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Days after the engagement starts.' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(730)
  dueAfterDays?: number | null;
}

export class UpsertTaskTemplateDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() id?: string;

  @ApiProperty({ nullable: true, description: 'The service (engagement type) it is for.' })
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  serviceId!: string | null;

  @ApiProperty() @IsString() @MaxLength(120) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;

  @ApiProperty({ type: [TaskTemplateItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TaskTemplateItemDto)
  items!: TaskTemplateItemDto[];
}

export class ApplyTaskTemplateDto {
  @ApiProperty() @IsUUID() templateId!: string;

  @ApiPropertyOptional({ nullable: true, description: 'Assign every new task to this person.' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  assigneeEmployeeId?: string | null;
}

export class UpdateTimesheetSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() standardMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() maxDayMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() longDayMinutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() minNoteChars?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() backDateDays?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() saturdayWorking?: boolean;
  @ApiPropertyOptional({ description: 'ISO weekday 1–7.' })
  @IsOptional()
  @IsInt()
  lockWeekday?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() oneTimeNeedsApproval?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() billApprovedOnly?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() approvalSlaDays?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() budgetWarnPct?: number;
  @ApiPropertyOptional() @IsOptional() @Matches(DAY) goLiveOn?: string;

  @ApiPropertyOptional({ description: 'Reminder times (HH:MM IST) and on/off.' })
  @IsOptional()
  @IsObject()
  reminders?: Partial<TimesheetReminderSettings>;

  @ApiPropertyOptional({ description: '{ weights, targets, utilisationTargets }' })
  @IsOptional()
  @IsObject()
  kpi?: {
    weights?: Partial<Record<KpiKey, number>>;
    targets?: Partial<Record<Exclude<KpiKey, 'utilisation'>, number>>;
    utilisationTargets?: Record<string, number>;
  };
}

export class UpsertActivityCodeDto {
  @ApiProperty() @IsString() @MaxLength(40) code!: string;
  @ApiProperty() @IsString() @MaxLength(80) name!: string;

  @ApiProperty({ enum: ['follow', 'non_chargeable'] })
  @IsIn(['follow', 'non_chargeable'])
  billingDefault!: 'follow' | 'non_chargeable';

  @ApiProperty({ enum: ['engagement', 'one_time', 'both'] })
  @IsIn(['engagement', 'one_time', 'both'])
  appliesTo!: 'engagement' | 'one_time' | 'both';

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class TsReportQueryDto {
  @ApiProperty() @Matches(DAY) from!: string;
  @ApiProperty() @Matches(DAY) to!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() officeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() employeeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() gradeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() partnerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() entityId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) engagementType?: string;
}

export class TsExportQueryDto extends TsReportQueryDto {
  @ApiProperty({ enum: ['csv', 'xlsx', 'pdf'] })
  @IsIn(['csv', 'xlsx', 'pdf'])
  format!: 'csv' | 'xlsx' | 'pdf';
}

export class ScorecardQueryDto {
  @ApiProperty() @Matches(MONTH) month!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() employeeId?: string;
}

export class RateEmployeeDto {
  @ApiProperty() @Matches(MONTH) month!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(5) rating!: number;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class DayViewQueryDto {
  @ApiPropertyOptional({ description: 'Someone whose timesheet you read.' })
  @IsOptional()
  @IsUUID()
  employeeId?: string;
}

export class PickEngagementsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class OneTimeQueryDto {
  @ApiPropertyOptional({ description: '"1" includes closed ones.' })
  @IsOptional()
  @IsIn(['0', '1'])
  all?: '0' | '1';
}

export class ApprovalsQueryDto {
  @ApiPropertyOptional({ enum: ['mine', 'all'] })
  @IsOptional()
  @IsIn(['mine', 'all'])
  scope?: 'mine' | 'all';
}

export const REPORT_CODES = TS_REPORT_CODES;
