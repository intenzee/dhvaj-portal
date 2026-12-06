import { Controller, Get, Query, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSION, type FilingFiguresRegister } from '@hsdg/contracts';
import { CurrentPrincipal, RequirePermissions } from '../auth/auth.decorators';
import { rlsContextFromPrincipal, type Principal } from '../auth/principal';
import { FilingFiguresQueryDto } from './dto/filing-workspace.dto';
import { FilingFiguresRegisterService } from './filing-figures-register.service';

/**
 * Change list 10 — Reports → Filing figures: one row per filing with every
 * figure it recorded, and the same as Excel. RLS limits both to the filings
 * the caller can already open.
 */
@ApiTags('filing-workspace')
@Controller('reports/filing-figures')
export class FilingFiguresRegisterController {
  constructor(private readonly register: FilingFiguresRegisterService) {}

  @Get()
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({ summary: 'Every filing’s figures, filtered; totals per form' })
  list(
    @CurrentPrincipal() principal: Principal,
    @Query() q: FilingFiguresQueryDto,
  ): Promise<FilingFiguresRegister> {
    return this.register.register(rlsContextFromPrincipal(principal), q);
  }

  @Get('export')
  @RequirePermissions(PERMISSION.engagementRead)
  @ApiOperation({ summary: 'The same register as an Excel workbook (audited)' })
  async export(
    @CurrentPrincipal() principal: Principal,
    @Query() q: FilingFiguresQueryDto,
  ): Promise<StreamableFile> {
    const f = await this.register.workbook(rlsContextFromPrincipal(principal), q);
    return new StreamableFile(f.buffer, {
      type: f.type,
      disposition: `attachment; filename="${f.filename}"`,
      length: f.buffer.length,
    });
  }
}
