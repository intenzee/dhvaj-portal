import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  PERMISSION,
  type ApprovalSignInUsers,
  type PendingSignInRequest,
  type SignInRequestCollected,
  type SignInRequestStarted,
} from '@hsdg/contracts';
import { CurrentPrincipal, Public, RequirePermissions } from './auth.decorators';
import { ApprovalSignInDto, CollectSignInDto, SignInRequestDto } from './dto/sign-in-request.dto';
import type { Principal } from './principal';
import { SignInRequestsService } from './sign-in-requests.service';

/**
 * Sign-in by approval: a person asks, an administrator (user.manage) lets them
 * in with one click, and the browser that asked collects the session.
 */
@ApiTags('auth')
@Controller()
export class SignInRequestsController {
  constructor(private readonly requests: SignInRequestsService) {}

  @Post('auth/sign-in-requests')
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Ask to sign in by approval',
    description:
      'The same answer whether or not the email may use it; only then are administrators told.',
  })
  start(
    @Body() dto: SignInRequestDto,
    // req.ip: the socket peer, or the client behind the proxies TRUST_PROXY names.
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ): Promise<SignInRequestStarted> {
    return this.requests.start(dto.email, { ip, userAgent });
  }

  @Post('auth/sign-in-requests/:id/collect')
  @Public()
  @HttpCode(200)
  // Asked every 3 s per waiting browser; an office shares one address.
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiOperation({
    summary: 'How the request stands; the session, once, when it was approved',
    description: '404 for an unknown request or a wrong secret.',
  })
  collect(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CollectSignInDto,
  ): Promise<SignInRequestCollected> {
    return this.requests.collect(id, dto.secret);
  }

  @Get('auth/sign-in-requests')
  @RequirePermissions(PERMISSION.userManage)
  @ApiOperation({ summary: 'Requests waiting for an administrator (not your own)' })
  pending(@CurrentPrincipal() principal: Principal): Promise<PendingSignInRequest[]> {
    return this.requests.pending(principal);
  }

  @Post('auth/sign-in-requests/:id/approve')
  @HttpCode(204)
  @RequirePermissions(PERMISSION.userManage)
  @ApiOperation({
    summary: 'Let this one request in (audited)',
    description:
      'Never your own. 409 when it was replaced, answered, used or ran out; the approval never moves to a newer request.',
  })
  approve(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.requests.decide(principal, id, 'approved');
  }

  @Post('auth/sign-in-requests/:id/deny')
  @HttpCode(204)
  @RequirePermissions(PERMISSION.userManage)
  @ApiOperation({ summary: 'Refuse this request (audited)' })
  deny(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.requests.decide(principal, id, 'denied');
  }

  @Get('user-approval-sign-in')
  @RequirePermissions(PERMISSION.userManage)
  @ApiOperation({
    summary: 'Who may sign in by approval',
    description: 'A map of user id → { enabledAt }. Everyone else is absent.',
  })
  users(): Promise<ApprovalSignInUsers> {
    return this.requests.users();
  }

  @Put('users/:id/approval-sign-in')
  @HttpCode(204)
  @RequirePermissions(PERMISSION.userManage)
  @ApiOperation({
    summary: 'Switch sign-in by approval on or off for a person (audited)',
    description:
      'Not on for yourself, nor for an account that must sign in with Microsoft. Off ends their approved sessions.',
  })
  setEnabled(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApprovalSignInDto,
  ): Promise<void> {
    return this.requests.setEnabled(principal, id, dto.enabled);
  }
}
