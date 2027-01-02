import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { ZodType } from 'zod';
import {
  CurrentTenant,
  CurrentUser,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { Action } from '../../../common/decorators/action.decorator';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import {
  OptionalUuidPipe,
  parseOptionalUuid,
} from '../../../common/utils/uuid.util';
import { DOCUMENT_TEMPLATE_TYPES } from '../../../core/typst';
import { DocumentTemplateService } from '../services/sub-modules/document-template.service';
import {
  BranchScopeTemplateActionDto,
  DocumentPreviewResponseDto,
  DocumentTemplateResponseDto,
  ListDocumentTemplatesResponseDto,
  PreviewDocumentTemplateDto,
  PublishDocumentTemplateDto,
  branchScopeActionSchema,
  previewDocumentTemplateSchema,
  publishDocumentTemplateSchema,
} from './dto/document-templates.dto';

function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new ForbiddenException('Authenticated tenant context is required.');
  }
  return tenantId;
}

function requireUserId(user: AuthenticatedUser | undefined): string {
  if (!user?.userId) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return user.userId;
}

function parseOrThrow<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Request payload validation failed.',
      errors: parsed.error.flatten(),
    });
  }
  return parsed.data;
}

/**
 * Layer 2 REST Controller for Document Template Studio & Append-Only Versioning.
 * Tenant and actor context derived strictly from @CurrentTenant() / @CurrentUser().
 */
@ApiTags('document-templates')
@Controller('config/templates')
export class DocumentTemplatesController {
  constructor(private readonly templateService: DocumentTemplateService) {}

  @Get()
  @Action('core-hr.templates.view')
  @ApiOperation({
    summary:
      'List active document templates across all 7 types, allowlisted merge tokens, and layout presets',
  })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiOkResponse({
    type: ListDocumentTemplatesResponseDto,
    description: 'Active templates, allowlisted merge tokens, and layout presets',
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  listTemplates(
    @CurrentTenant() tenantId: string | null,
    @Query('branchId', new OptionalUuidPipe('branchId')) branchId?: string,
  ) {
    return this.templateService.listActiveTemplates(
      requireTenant(tenantId),
      parseOptionalUuid(branchId, 'branchId'),
    );
  }

  @Get(':docType/versions')
  @Action('core-hr.templates.view')
  @ApiOperation({
    summary: 'List append-only historical versions for a document template type',
  })
  @ApiParam({ name: 'docType', enum: [...DOCUMENT_TEMPLATE_TYPES] })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiOkResponse({
    type: [DocumentTemplateResponseDto],
    description: 'Append-only template version history (descending)',
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  listVersions(
    @CurrentTenant() tenantId: string | null,
    @Param('docType') docType: string,
    @Query('branchId', new OptionalUuidPipe('branchId')) branchId?: string,
  ) {
    return this.templateService.listTemplateVersions(
      requireTenant(tenantId),
      docType,
      parseOptionalUuid(branchId, 'branchId'),
    );
  }

  @Put(':docType')
  @Action('core-hr.templates.update')
  @ApiOperation({
    summary:
      'Publish the next append-only version of a document template with WORM audit',
  })
  @ApiParam({ name: 'docType', enum: [...DOCUMENT_TEMPLATE_TYPES] })
  @ApiBody({ type: PublishDocumentTemplateDto })
  @ApiOkResponse({
    type: DocumentTemplateResponseDto,
    description: 'Published append-only template version',
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  publishTemplate(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('docType') docType: string,
    @Body() body: PublishDocumentTemplateDto,
  ) {
    const dto = parseOrThrow(publishDocumentTemplateSchema, body);
    return this.templateService.publishNextVersion(
      requireTenant(tenantId),
      docType,
      dto,
      requireUserId(user),
    );
  }

  @Post(':docType/reset')
  @HttpCode(HttpStatus.OK)
  @Action('core-hr.templates.update')
  @ApiOperation({
    summary:
      'Reset a document template to the Cambodia Official Standard as a new append-only version',
  })
  @ApiParam({ name: 'docType', enum: [...DOCUMENT_TEMPLATE_TYPES] })
  @ApiBody({ type: BranchScopeTemplateActionDto, required: false })
  @ApiOkResponse({
    type: DocumentTemplateResponseDto,
    description: 'New append-only version reset to Cambodia Official Standard',
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  resetTemplate(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('docType') docType: string,
    @Body() body?: BranchScopeTemplateActionDto,
  ) {
    const dto = parseOrThrow(branchScopeActionSchema, body ?? {});
    return this.templateService.resetToCambodiaStandard(
      requireTenant(tenantId),
      docType,
      requireUserId(user),
      dto.branchId ?? null,
    );
  }

  @Post(':docType/restore/:version')
  @HttpCode(HttpStatus.OK)
  @Action('core-hr.templates.update')
  @ApiOperation({
    summary:
      'Restore a historical document template version by cloning it into a new append-only version',
  })
  @ApiParam({ name: 'docType', enum: [...DOCUMENT_TEMPLATE_TYPES] })
  @ApiParam({ name: 'version', type: Number, example: 1 })
  @ApiBody({ type: BranchScopeTemplateActionDto, required: false })
  @ApiOkResponse({
    type: DocumentTemplateResponseDto,
    description: 'Cloned append-only template version restored from history',
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  restoreVersion(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('docType') docType: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body?: BranchScopeTemplateActionDto,
  ) {
    const dto = parseOrThrow(branchScopeActionSchema, body ?? {});
    return this.templateService.restoreVersion(
      requireTenant(tenantId),
      docType,
      version,
      requireUserId(user),
      dto.branchId ?? null,
    );
  }

  @Post(':docType/preview')
  @HttpCode(HttpStatus.OK)
  @Action('core-hr.templates.view')
  @ApiOperation({
    summary:
      'Generate instant structured WYSIWYG JSON & HTML preview for a draft or active template',
  })
  @ApiParam({ name: 'docType', enum: [...DOCUMENT_TEMPLATE_TYPES] })
  @ApiBody({ type: PreviewDocumentTemplateDto, required: false })
  @ApiOkResponse({
    type: DocumentPreviewResponseDto,
    description: 'Structured WYSIWYG preview payload and sanitized HTML',
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  previewTemplate(
    @CurrentTenant() tenantId: string | null,
    @Param('docType') docType: string,
    @Body() body?: PreviewDocumentTemplateDto,
  ) {
    const dto = parseOrThrow(previewDocumentTemplateSchema, body ?? {});
    return this.templateService.previewTemplate(
      requireTenant(tenantId),
      docType,
      dto,
    );
  }

  @Post(':docType/preview-pdf')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  @Action('core-hr.templates.view')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Compile a throttled (15/min) sandboxed Typst Sample PDF preview for a draft or active template',
  })
  @ApiParam({ name: 'docType', enum: [...DOCUMENT_TEMPLATE_TYPES] })
  @ApiBody({ type: PreviewDocumentTemplateDto, required: false })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    schema: { type: 'string', format: 'binary' },
    description: 'application/pdf binary stream',
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async previewTemplatePdf(
    @CurrentTenant() tenantId: string | null,
    @Param('docType') docType: string,
    @Body() body?: PreviewDocumentTemplateDto,
  ): Promise<StreamableFile> {
    const dto = parseOrThrow(previewDocumentTemplateSchema, body ?? {});
    const rendered = await this.templateService.previewTemplatePdf(
      requireTenant(tenantId),
      docType,
      dto,
    );
    return new StreamableFile(rendered.buffer, {
      type: rendered.contentType,
      disposition: `inline; filename="${rendered.filename}"`,
      length: rendered.byteLength,
    });
  }
}
