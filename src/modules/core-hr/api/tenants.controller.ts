import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import {
  AllowAuthenticated,
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { CoreHrService } from '../services/core-hr.service';
import {
  MAX_TENANT_BRAND_ASSET_BYTES,
  TENANT_BRAND_ASSET_KINDS,
  type UploadedBrandAssetFile,
} from '../services/sub-modules/tenant-branding-config.service';
import {
  parseBody,
  requireActorUser,
  requireTenant,
} from './core-hr-context.util';
import {
  TenantAssetUploadBodyDto,
  TenantAssetUploadResponseDto,
  TenantOverrideSprawlResponseDto,
  TenantResponseDto,
  TenantSummaryResponseDto,
  UpdateTenantDto,
  updateTenantSchema,
} from './dto/core-hr.dto';

interface AssetHttpRequestLike {
  headers?: Record<string, string | string[] | undefined>;
}

interface AssetHttpResponseLike {
  status(code: number): AssetHttpResponseLike;
  setHeader(name: string, value: string): void;
  send(body?: Buffer): void;
}

@ApiTags('tenants')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('tenants')
export class TenantsController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get('current')
  @RequirePermission('core-hr:tenants:read', 'TENANT')
  @ApiOperation({ summary: 'Get active tenant organization profile' })
  @ApiOkResponse({ type: TenantResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  getCurrentTenant(
    @CurrentTenant() tenantId: string | null,
  ): Promise<TenantResponseDto> {
    return this.coreHrService.findTenantById(requireTenant(tenantId));
  }

  @Patch('current')
  @RequirePermission('core-hr:tenants:write', 'TENANT')
  @ApiOperation({ summary: 'Update active tenant organization profile' })
  @ApiBody({ type: UpdateTenantDto })
  @ApiOkResponse({ type: TenantResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiUnprocessableEntityResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateCurrentTenant(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<TenantResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const dto = parseBody(updateTenantSchema, body);
    return this.coreHrService.updateTenant(resolvedTenantId, {
      ...dto,
      actorUserId: actor.userId,
    });
  }

  @Get('current/summary')
  @RequirePermission('core-hr:tenants:read', 'TENANT')
  @ApiOperation({
    summary: 'Get live dashboard KPI summary for the active tenant',
  })
  @ApiOkResponse({ type: TenantSummaryResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  getCurrentTenantSummary(
    @CurrentTenant() tenantId: string | null,
  ): Promise<TenantSummaryResponseDto> {
    return this.coreHrService.getTenantSummary(requireTenant(tenantId));
  }

  @Get('current/override-sprawl')
  @RequirePermission('core-hr:tenants:read', 'TENANT')
  @ApiOperation({
    summary:
      'Get tenant-wide L2 org-unit configuration override sprawl summary (PLT-07)',
  })
  @ApiOkResponse({ type: TenantOverrideSprawlResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  getCurrentTenantOverrideSprawl(
    @CurrentTenant() tenantId: string | null,
  ): Promise<TenantOverrideSprawlResponseDto> {
    return this.coreHrService.getOverrideSprawl(requireTenant(tenantId));
  }

  @Post('current/assets/:kind')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:tenants:write', 'TENANT')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_TENANT_BRAND_ASSET_BYTES,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Upload active tenant brand logo or official company stamp (PNG/JPEG/WebP <= 2 MB) into R2 storage',
  })
  @ApiParam({
    name: 'kind',
    enum: [...TENANT_BRAND_ASSET_KINDS],
    description: 'Brand asset kind: logo or stamp',
  })
  @ApiBody({ type: TenantAssetUploadBodyDto })
  @ApiCreatedResponse({ type: TenantAssetUploadResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiPayloadTooLargeResponse({ type: ProblemDetailsDto })
  @ApiUnsupportedMediaTypeResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  uploadCurrentTenantAsset(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('kind') kind: string,
    @UploadedFile() file: UploadedBrandAssetFile | undefined,
  ): Promise<TenantAssetUploadResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    return this.coreHrService.uploadTenantAsset(
      resolvedTenantId,
      kind,
      file,
      actor.userId,
    );
  }

  @Get('current/assets/:kind')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Stream active tenant brand logo or official stamp via authenticated tenant-scoped proxy',
  })
  @ApiParam({
    name: 'kind',
    enum: [...TENANT_BRAND_ASSET_KINDS],
    description: 'Brand asset kind: logo or stamp',
  })
  @ApiProduces('image/png', 'image/jpeg', 'image/webp')
  @ApiOkResponse({
    description: 'Binary image payload of the active tenant brand asset',
    content: {
      'image/png': { schema: { type: 'string', format: 'binary' } },
      'image/jpeg': { schema: { type: 'string', format: 'binary' } },
      'image/webp': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async getCurrentTenantAsset(
    @CurrentTenant() tenantId: string | null,
    @Param('kind') kind: string,
    @Req() req: AssetHttpRequestLike,
    @Res() res: AssetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenant(tenantId);
    const asset = await this.coreHrService.getTenantAsset(
      resolvedTenantId,
      kind,
    );

    const rawIfNoneMatch = req?.headers?.['if-none-match'];
    const ifNoneMatch = Array.isArray(rawIfNoneMatch)
      ? rawIfNoneMatch[0]
      : rawIfNoneMatch;

    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('ETag', asset.etag);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (ifNoneMatch && ifNoneMatch.trim() === asset.etag) {
      res.status(HttpStatus.NOT_MODIFIED).send();
      return;
    }

    res.setHeader('Content-Type', asset.contentType);
    res.status(HttpStatus.OK).send(asset.buffer);
  }
}
