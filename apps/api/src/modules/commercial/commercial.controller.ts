import {
  Body,
  HttpCode,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  FEATURE_FLAG,
  PERMISSION,
  type EngagementCommercial,
  type InvoiceDetail,
  type InvoiceGstDefault,
  type InvoiceRecord,
  type Paginated,
} from '@hsdg/contracts';
import {
  CurrentPrincipal,
  RequireAnyPermission,
  RequirePermissions,
} from '../auth/auth.decorators';
import { rlsContextFromPrincipal, type Principal } from '../auth/principal';
import { paginate } from '../../common/pagination/pagination.dto';
import { FeatureFlagsService } from '../../common/feature-flags/feature-flags.service';
import { CommercialService } from './commercial.service';
import {
  CreateInvoiceDto,
  DeleteInvoiceDto,
  InvoiceLineDto,
  InvoiceListQueryDto,
  SetInvoiceStatusDto,
  UpdateInvoiceDto,
  UpdateInvoiceLineDto,
  UpsertCommercialDto,
} from './dto/commercial.dto';

/**
 * Commercial Scope & Billing (spec §31), routed under the engagement. Reads need
 * `engagement.read` (RLS scopes to members); writes need `engagement.manage`
 * (RLS scopes to leads) — the same floor as the components and review engines.
 */
@ApiTags('commercial')
@Controller('engagements')
export class CommercialController {
  constructor(
    private readonly commercial: CommercialService,
    private readonly flags: FeatureFlagsService,
  ) {}

  // ── Commercial configuration ────────────────────────────────────────────

  @Get(':id/commercial')
  @RequireAnyPermission(PERMISSION.engagementRead, PERMISSION.engagementReadCommercial)
  @ApiOperation({ summary: 'Get the engagement’s commercial configuration (§31).' })
  getCommercial(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<EngagementCommercial> {
    return this.commercial.getCommercial(rlsContextFromPrincipal(principal), id);
  }

  @Patch(':id/commercial')
  @RequirePermissions(PERMISSION.engagementManage)
  @ApiOperation({ summary: 'Create or amend the engagement’s commercial configuration (audited).' })
  upsertCommercial(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpsertCommercialDto,
  ): Promise<EngagementCommercial> {
    return this.commercial.upsertCommercial(rlsContextFromPrincipal(principal), id, dto);
  }

  // ── Invoices ────────────────────────────────────────────────────────────

  @Get(':id/invoices')
  @RequireAnyPermission(PERMISSION.engagementRead, PERMISSION.engagementReadCommercial)
  @ApiOperation({ summary: 'List the engagement’s invoices (paginated; filter ?status=).' })
  listInvoices(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: InvoiceListQueryDto,
  ): Promise<Paginated<InvoiceRecord>> {
    const filter = query.status ? { status: query.status } : {};
    return this.commercial
      .listInvoices(rlsContextFromPrincipal(principal), id, query, filter)
      .then((result) => paginate(result, query));
  }

  @Post(':id/invoices')
  @RequireAnyPermission(PERMISSION.engagementManage, PERMISSION.billingManage)
  @ApiOperation({ summary: 'Create a draft invoice with optional lines (audited).' })
  createInvoice(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateInvoiceDto,
  ): Promise<InvoiceDetail> {
    return this.commercial.createInvoice(rlsContextFromPrincipal(principal), id, dto);
  }

  @Get(':id/invoices/:invoiceId')
  @RequireAnyPermission(PERMISSION.engagementRead, PERMISSION.engagementReadCommercial)
  @ApiOperation({ summary: 'Get an invoice with its line items.' })
  getInvoice(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ): Promise<InvoiceDetail> {
    return this.commercial.getInvoice(rlsContextFromPrincipal(principal), id, invoiceId);
  }

  @Patch(':id/invoices/:invoiceId')
  @RequireAnyPermission(PERMISSION.engagementManage, PERMISSION.billingManage)
  @ApiOperation({
    summary:
      "Amend an invoice header — a draft's, or an issued invoice's until money or a filed GSTR-1 stands on it (audited; optimistic-locked).",
  })
  updateInvoice(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Body() dto: UpdateInvoiceDto,
  ): Promise<InvoiceDetail> {
    return this.commercial.updateInvoice(rlsContextFromPrincipal(principal), id, invoiceId, dto);
  }

  @Post(':id/invoices/:invoiceId/status')
  @RequireAnyPermission(PERMISSION.engagementManage, PERMISSION.billingManage)
  @ApiOperation({
    summary: 'Transition an invoice’s status (§31: issue / mark paid / void; audited).',
  })
  setStatus(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Body() dto: SetInvoiceStatusDto,
  ): Promise<InvoiceDetail> {
    return this.commercial.setStatus(rlsContextFromPrincipal(principal), id, invoiceId, dto, {
      permissions: principal.permissions,
      // ff_billing_v2 makes the reason for voiding an issued invoice required.
      reasonRequired: this.flags.isOnFor(FEATURE_FLAG.billing, principal.officeCode),
    });
  }

  @Get(':id/invoice-gst')
  @RequireAnyPermission(PERMISSION.engagementRead, PERMISSION.engagementReadCommercial)
  @ApiOperation({ summary: 'CGST + SGST or IGST by default: the state the client is billed in.' })
  gstDefault(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<InvoiceGstDefault> {
    return this.commercial.gstDefault(rlsContextFromPrincipal(principal), id);
  }

  @Get(':id/invoices/:invoiceId/pdf')
  @RequireAnyPermission(PERMISSION.engagementRead, PERMISSION.engagementReadCommercial)
  @ApiOperation({ summary: 'The issued invoice as a PDF (PS-201; kept at issue).' })
  async invoicePdf(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ): Promise<StreamableFile> {
    const pdf = await this.commercial.invoicePdf(rlsContextFromPrincipal(principal), id, invoiceId);
    return new StreamableFile(pdf.data, {
      type: 'application/pdf',
      disposition: `inline; filename="${pdf.filename}"`,
    });
  }

  @Post(':id/invoices/:invoiceId/lines')
  @RequireAnyPermission(PERMISSION.engagementManage, PERMISSION.billingManage)
  @ApiOperation({ summary: 'Add a line to an invoice that may be edited (audited).' })
  addLine(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Body() dto: InvoiceLineDto,
  ): Promise<InvoiceDetail> {
    return this.commercial.addLine(rlsContextFromPrincipal(principal), id, invoiceId, dto);
  }

  @Patch(':id/invoices/:invoiceId/lines/:lineId')
  @RequireAnyPermission(PERMISSION.engagementManage, PERMISSION.billingManage)
  @ApiOperation({
    summary:
      "Edit a line — a draft's, or an issued invoice's until money or a filed GSTR-1 stands on it (audited; the PDF is redone).",
  })
  updateLine(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body() dto: UpdateInvoiceLineDto,
  ): Promise<InvoiceDetail> {
    return this.commercial.updateLine(
      rlsContextFromPrincipal(principal),
      id,
      invoiceId,
      lineId,
      dto,
    );
  }

  @Delete(':id/invoices/:invoiceId')
  @HttpCode(204)
  @RequireAnyPermission(PERMISSION.engagementManage, PERMISSION.billingManage)
  @ApiOperation({
    summary:
      'Delete an invoice: a draft goes; an issued one is voided and hidden, its number kept used (audited).',
  })
  async deleteInvoice(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Body() dto: DeleteInvoiceDto,
  ): Promise<void> {
    await this.commercial.deleteInvoice(
      rlsContextFromPrincipal(principal),
      id,
      invoiceId,
      dto?.reason ?? null,
    );
  }

  @Delete(':id/invoices/:invoiceId/lines/:lineId')
  @RequireAnyPermission(PERMISSION.engagementManage, PERMISSION.billingManage)
  @ApiOperation({ summary: 'Remove a line from an invoice that may be edited (audited).' })
  removeLine(
    @CurrentPrincipal() principal: Principal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
  ): Promise<InvoiceDetail> {
    return this.commercial.removeLine(rlsContextFromPrincipal(principal), id, invoiceId, lineId);
  }
}
