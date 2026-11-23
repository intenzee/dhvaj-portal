import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ENGAGEMENT_STATUS,
  FEATURE_FLAG,
  LIFECYCLE_ACTION,
  PERMISSION,
  type BulkEngagementPeopleResult,
  type LifecycleAction,
  type Paginated,
} from '@hsdg/contracts';
import { CurrentPrincipal, RequirePermissions } from '../auth/auth.decorators';
import { rlsContextFromPrincipal, type Principal } from '../auth/principal';
import { PaginationQueryDto, paginate } from '../../common/pagination/pagination.dto';
import { FeatureFlagsService } from '../../common/feature-flags/feature-flags.service';
import { EngagementsService } from './engagements.service';
import { EngagementLifecycleService } from './lifecycle/engagement-lifecycle.service';
import { EngagementWorkflowService } from './lifecycle/engagement-workflow.service';
import type {
  EngagementDetail,
  EngagementFilter,
  EngagementSummary,
  LifecycleHistoryRecord,
} from './engagements.types';
import { CreateEngagementDto } from './dto/create-engagement.dto';
import { UpdateEngagementDto } from './dto/update-engagement.dto';
import { AddServiceDto } from './dto/add-service.dto';
import { AddCoveredEntityDto } from './dto/add-covered-entity.dto';
import { EngagementListQueryDto } from './dto/engagement-list-query.dto';
import {
  AssignTeamMemberDto,
  BulkEngagementPeopleDto,
  UpdateTeamMemberDto,
  ReassignManagerDto,
  ReassignPartnerDto,
} from './dto/engagement-commands.dto';
import {
  LifecycleTransitionDto,
  PutOnHoldDto,
  ReopenEngagementDto,
  WorkflowTransitionDto,
} from './dto/lifecycle-transition.dto';

/** The statuses someone without engagement.manage may create an engagement in:
 *  acceptance stays with the partner and manager named on it. */
const CREATE_STATUSES_WITHOUT_MANAGE: readonly string[] = [
  ENGAGEMENT_STATUS.prospect,
  ENGAGEMENT_STATUS.pendingAcceptance,
];

@ApiTags('engagements')
@Controller('engagements')
export class EngagementsController {
  constructor(
    private readonly engagements: EngagementsService,
    private readonly lifecycle: EngagementLifecycleService,
    private readonly workflow: EngagementWorkflowService,
    private readonly flags: FeatureFlagsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: 'List engagements the caller can access (paginated)',
    description:
      'RLS-scoped to assignment (EP / manager / team), independent of office. Firm-wide roles see all. Filter by status/entity/service/office or ?mine=true. Merged engagements are listed only with ?status=merged.',
  })
  async list(
    @CurrentPrincipal() principal: Principal,
    @Query() query: EngagementListQueryDto,
  ): Promise<Paginated<EngagementSummary>> {
    const filter: EngagementFilter = {};
    if (query.status) filter.status = query.status;
    if (query.kind) filter.kind = query.kind;
    if (query.entityId) filter.entityId = query.entityId;
    if (query.serviceCode) filter.serviceCode = query.serviceCode;
    if (query.officeCode) filter.officeCode = query.officeCode;
    if (query.mine !== undefined) filter.mine = query.mine;
    if (query.search) filter.search = query.search;
    if (query.section?.length) filter.section = query.section;
    const result = await this.engagements.listEngagements(
      rlsContextFromPrincipal(principal),
      filter,
      query,
    );
    return paginate(result, query);
  }

  @Get(':id')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: 'Get an engagement with its team',
    description: '404 unless the caller is assigned (or firm-wide) — scope is not leaked.',
  })
  async getById(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<EngagementDetail> {
    const engagement = await this.engagements.getEngagementById(
      rlsContextFromPrincipal(principal),
      id,
    );
    if (!engagement) throw new NotFoundException('Engagement not found.');
    return engagement;
  }

  @Post()
  @RequirePermissions(PERMISSION.engagementCreate)
  @ApiOperation({
    summary: 'Create an engagement (audited)',
    description:
      'Any staff member may create one (engagement.create). Without engagement.manage it starts ' +
      'as Prospect or Pending Acceptance — the partner and manager named on it take it from there.',
  })
  create(
    @CurrentPrincipal() principal: Principal,
    @Body() dto: CreateEngagementDto,
  ): Promise<EngagementDetail> {
    if (
      !this.flags.isOn(FEATURE_FLAG.engagementKinds) &&
      (dto.kind !== undefined || dto.years !== undefined || dto.streams !== undefined)
    ) {
      throw new BadRequestException('Engagement kinds are not enabled.');
    }
    if (
      !principal.permissions.includes(PERMISSION.engagementManage) &&
      !CREATE_STATUSES_WITHOUT_MANAGE.includes(dto.status ?? ENGAGEMENT_STATUS.prospect)
    ) {
      throw new ForbiddenException(
        'Create it as Prospect or Pending Acceptance — the Engagement Partner accepts it.',
      );
    }
    return this.engagements.createEngagement(rlsContextFromPrincipal(principal), dto, {
      kycGate: this.flags.isOnFor(FEATURE_FLAG.clientKyc, principal.officeCode),
    });
  }

  @Patch(':id')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Update an engagement (audited; optimistic concurrency)' })
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateEngagementDto,
  ): Promise<EngagementDetail> {
    if (
      dto.engagementManagerEmployeeId !== undefined &&
      !principal.permissions.includes(PERMISSION.engagementAssign)
    ) {
      throw new ForbiddenException(
        'Only the Managing Partner or an administrator can change the manager.',
      );
    }
    return this.engagements.updateEngagement(rlsContextFromPrincipal(principal), id, dto);
  }

  @Post('people/bulk')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: 'RBAC-2 · Give many engagements a partner, manager and/or team members (audited)',
    description:
      'Each engagement is checked on its own, as one at a time: the partner needs engagement.assign; the manager the EP or client partner while open; the team any lead while open. The rest still go through.',
  })
  bulkPeople(
    @CurrentPrincipal() principal: Principal,
    @Body() dto: BulkEngagementPeopleDto,
  ): Promise<BulkEngagementPeopleResult> {
    return this.engagements.bulkPeople(
      rlsContextFromPrincipal(principal),
      dto,
      principal.permissions.includes(PERMISSION.engagementAssign),
    );
  }

  @Post(':id/reassign-partner')
  @RequirePermissions(PERMISSION.engagementAssign)
  @ApiOperation({
    summary: 'Change the accountable Engagement Partner (audited)',
    description: 'Managing Partner or administrator, at any stage.',
  })
  reassignPartner(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReassignPartnerDto,
  ): Promise<EngagementDetail> {
    return this.engagements.reassignPartner(
      rlsContextFromPrincipal(principal),
      id,
      dto.engagementPartnerEmployeeId,
      dto.reason,
      dto.version,
    );
  }

  @Post(':id/reassign-manager')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: 'Change the Engagement Manager (audited)',
    description:
      'Managing Partner or administrator at any stage; the Engagement Partner while the engagement is open.',
  })
  reassignManager(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReassignManagerDto,
  ): Promise<EngagementDetail> {
    return this.engagements.reassignManager(
      rlsContextFromPrincipal(principal),
      id,
      dto.engagementManagerEmployeeId,
      dto.reason,
      dto.version,
      principal.permissions.includes(PERMISSION.engagementAssign),
    );
  }

  @Post(':id/team')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: 'Assign a team member (audited)',
    description:
      'Managing Partner or administrator at any stage; the Engagement Partner or Manager while the engagement is open.',
  })
  assignTeam(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignTeamMemberDto,
  ): Promise<EngagementDetail> {
    return this.engagements.assignTeamMember(
      rlsContextFromPrincipal(principal),
      id,
      dto,
      principal.permissions.includes(PERMISSION.engagementAssign),
    );
  }

  @Patch(':id/team/:employeeId')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: "RBAC-2 · Change a team member's role (audited)",
    description: 'Who may: as for adding.',
  })
  updateTeamMember(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('employeeId', new ParseUUIDPipe()) employeeId: string,
    @Body() dto: UpdateTeamMemberDto,
  ): Promise<EngagementDetail> {
    return this.engagements.updateTeamMemberRole(
      rlsContextFromPrincipal(principal),
      id,
      employeeId,
      dto,
      principal.permissions.includes(PERMISSION.engagementAssign),
    );
  }

  @Delete(':id/team/:employeeId')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: 'Remove a team member (audited)',
    description:
      'Who may: as for adding. Their open tasks go to `handoverTo`, required when they have any.',
  })
  removeTeam(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('employeeId', new ParseUUIDPipe()) employeeId: string,
    @Query('handoverTo', new ParseUUIDPipe({ optional: true })) handoverTo?: string,
  ): Promise<EngagementDetail> {
    return this.engagements.removeTeamMember(
      rlsContextFromPrincipal(principal),
      id,
      employeeId,
      handoverTo,
      principal.permissions.includes(PERMISSION.engagementAssign),
    );
  }

  // ── Services (multi-service engagements, §9–§10) ─────────────────────────

  @Get(':id/services')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({ summary: 'List the service lines carried by an engagement' })
  async listServices(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const detail = await this.engagements.getEngagementById(rlsContextFromPrincipal(principal), id);
    if (!detail) throw new NotFoundException('Engagement not found.');
    return detail.services;
  }

  @Post(':id/services')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Add a service line to an engagement (audited)' })
  addService(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AddServiceDto,
  ): Promise<EngagementDetail> {
    return this.engagements.addService(rlsContextFromPrincipal(principal), id, dto);
  }

  @Delete(':id/services/:serviceLineId')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Remove (soft-cancel) a service line from an engagement (audited)' })
  removeService(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('serviceLineId', new ParseUUIDPipe()) serviceLineId: string,
  ): Promise<EngagementDetail> {
    return this.engagements.removeService(rlsContextFromPrincipal(principal), id, serviceLineId);
  }

  // ── Covered entities (multi-entity / group engagements, §30) ─────────────

  @Get(':id/entities')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({ summary: 'List the entities an engagement covers' })
  async listEntities(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const detail = await this.engagements.getEngagementById(rlsContextFromPrincipal(principal), id);
    if (!detail) throw new NotFoundException('Engagement not found.');
    return detail.coveredEntities;
  }

  @Post(':id/entities')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Add an entity to the engagement coverage (audited)' })
  addEntity(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AddCoveredEntityDto,
  ): Promise<EngagementDetail> {
    return this.engagements.addCoveredEntity(rlsContextFromPrincipal(principal), id, dto);
  }

  @Delete(':id/entities/:coverageId')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Remove (soft) an entity from the engagement coverage (audited)' })
  removeEntity(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('coverageId', new ParseUUIDPipe()) coverageId: string,
  ): Promise<EngagementDetail> {
    return this.engagements.removeCoveredEntity(rlsContextFromPrincipal(principal), id, coverageId);
  }

  // ── Lifecycle (Phase 6): explicit, guarded transitions — never a generic
  // "set status" endpoint. Each maps to exactly one hsdg.engagement_lifecycle_
  // transitions action; see EngagementLifecycleService for the shared
  // orchestration (validate → guard → version-checked mutate → history → audit).

  @Get(':id/lifecycle-history')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({
    summary: "The engagement's lifecycle history (its business journey)",
    description: 'Distinct from /audit — this is status transitions only, in order.',
  })
  lifecycleHistory(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<LifecycleHistoryRecord>> {
    return this.lifecycle
      .listHistory(rlsContextFromPrincipal(principal), id, query)
      .then((result) => paginate(result, query));
  }

  private runTransition(
    action: LifecycleAction,
    principal: Principal,
    id: string,
    dto: LifecycleTransitionDto | PutOnHoldDto | ReopenEngagementDto,
  ): Promise<EngagementDetail> {
    return this.lifecycle.transition(rlsContextFromPrincipal(principal), id, action, dto);
  }

  @Post(':id/submit-for-acceptance')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Submit a prospect for acceptance (audited)' })
  submitForAcceptance(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.submitForAcceptance, principal, id, dto);
  }

  @Post(':id/accept')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({
    summary: 'Accept the engagement (audited)',
    description: 'Requires an accountable Engagement Partner already assigned.',
  })
  accept(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.accept, principal, id, dto);
  }

  @Post(':id/start')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({
    summary: 'Start the engagement (audited)',
    description: "Initialises the service workflow at the service's configured initial state.",
  })
  start(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.start, principal, id, dto);
  }

  @Post(':id/put-on-hold')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Put the engagement on hold (audited; reason required)' })
  putOnHold(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PutOnHoldDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.putOnHold, principal, id, dto);
  }

  @Post(':id/resume')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({
    summary: 'Resume a held engagement (audited)',
    description:
      'Returns to the operational status recorded when the hold began — not always "active".',
  })
  resume(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.resume, principal, id, dto);
  }

  @Post(':id/complete')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({
    summary: 'Mark the engagement complete (audited)',
    description: 'Requires the service workflow to have reached its terminal state.',
  })
  complete(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.complete, principal, id, dto);
  }

  @Post(':id/close')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Close a completed engagement (audited)' })
  close(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.close, principal, id, dto);
  }

  @Post(':id/decline')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Decline a pending-acceptance engagement (audited)' })
  decline(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.decline, principal, id, dto);
  }

  @Post(':id/withdraw')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Withdraw an accepted or active engagement (audited)' })
  withdraw(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.withdraw, principal, id, dto);
  }

  @Post(':id/cancel')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Cancel a prospect or pending-acceptance engagement (audited)' })
  cancel(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LifecycleTransitionDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.cancel, principal, id, dto);
  }

  @Post(':id/reopen')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({
    summary: 'Reopen a completed or closed engagement (audited)',
    description: 'Managing-Partner-only governance action; reason required.',
  })
  reopen(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReopenEngagementDto,
  ): Promise<EngagementDetail> {
    return this.runTransition(LIFECYCLE_ACTION.reopen, principal, id, dto);
  }

  // ── Service workflow (Phase 6 foundation, §16-19): independent of lifecycle.

  @Post(':id/workflow-transitions')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({
    summary: 'Advance the service-workflow state (audited)',
    description:
      'Distinct from the engagement lifecycle — moves hsdg.engagements.current_workflow_state_id ' +
      'along the configured hsdg.workflow_transitions for the service’s workflow family. Requires the ' +
      'engagement to be "active" and the workflow already started (see POST .../start).',
  })
  advanceWorkflow(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: WorkflowTransitionDto,
  ): Promise<EngagementDetail> {
    return this.workflow.advance(rlsContextFromPrincipal(principal), id, dto);
  }
}
