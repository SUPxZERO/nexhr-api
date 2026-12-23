import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { ZodType } from 'zod';
import { DynamicConfigAuditService } from '../services/dynamic-config-audit.service';
import {
  AppendWormAuditDto,
  EvaluateWorkflowDto,
  PrepareRollbackDto,
  ReadOnlyReportQueryDto,
  RegisterCustomFieldDto,
  RunSandboxDraftDto,
  ValidateCustomFieldPayloadDto,
  appendWormAuditSchema,
  evaluateWorkflowSchema,
  prepareRollbackSchema,
  readOnlyReportQuerySchema,
  registerCustomFieldSchema,
  runSandboxDraftSchema,
  validateCustomFieldPayloadSchema,
} from './dto/dynamic-config-audit.dto';

function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new BadRequestException({
      message: 'Validation failed',
      errors: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

@ApiTags('dynamic-config-audit')
@Controller('config')
export class DynamicConfigAuditController {
  constructor(private readonly service: DynamicConfigAuditService) {}

  @Post('custom-fields')
  @ApiOperation({ summary: 'Register or update a dynamic JSONB custom field definition' })
  @ApiBody({ type: RegisterCustomFieldDto })
  registerCustomField(@Body() body: unknown) {
    const dto = parseOrThrow(registerCustomFieldSchema, body);
    return this.service.registerCustomField(dto);
  }

  @Post('custom-fields/validate')
  @ApiOperation({ summary: 'Validate a JSONB payload against compiled Zod custom field schemas' })
  @ApiBody({ type: ValidateCustomFieldPayloadDto })
  validateCustomFieldPayload(@Body() body: unknown) {
    const dto = parseOrThrow(validateCustomFieldPayloadSchema, body);
    return this.service.validateCustomFieldPayload(
      dto.definitions,
      dto.payload,
      dto.cacheKey,
    );
  }

  @Get('workflows/:actionKey')
  @ApiOperation({ summary: 'Resolve the active multi-stage approval workflow DAG for an actionKey' })
  @ApiQuery({ name: 'tenantId', required: false })
  async getWorkflowDag(
    @Param('actionKey') actionKey: string,
    @Query('tenantId') tenantId?: string,
  ) {
    const dag = await this.service.resolveWorkflowDag(actionKey, tenantId);
    if (!dag) {
      throw new NotFoundException(
        `No active workflow DAG found for actionKey "${actionKey}".`,
      );
    }
    return dag;
  }

  @Post('workflows/evaluate')
  @ApiOperation({ summary: 'Evaluate an approval stage transition with Four-Eyes SoD and targetVersion checks' })
  @ApiBody({ type: EvaluateWorkflowDto })
  evaluateWorkflow(@Body() body: unknown) {
    const dto = parseOrThrow(evaluateWorkflowSchema, body);
    return this.service.evaluateStageTransition(dto);
  }

  @Post('snapshots/sandbox')
  @ApiOperation({ summary: 'Run microdiff Dry-Run Sandbox and persist ChangeRequest + KnowledgeRuleSnapshot' })
  @ApiBody({ type: RunSandboxDraftDto })
  runSandbox(@Body() body: unknown) {
    const dto = parseOrThrow(runSandboxDraftSchema, body);
    return this.service.runSandboxAndSaveSnapshot(dto);
  }

  @Post('snapshots/rollback')
  @ApiOperation({ summary: 'Prepare a forward-only rollback snapshot referencing an earlier snapshot ID' })
  @ApiBody({ type: PrepareRollbackDto })
  prepareRollback(@Body() body: unknown) {
    const dto = parseOrThrow(prepareRollbackSchema, body);
    return this.service.prepareRollbackSnapshot(dto);
  }

  @Post('audit/worm')
  @ApiOperation({ summary: 'Append an immutable SHA-256-chained WORM audit entry' })
  @ApiBody({ type: AppendWormAuditDto })
  appendWormAudit(@Body() body: unknown) {
    const dto = parseOrThrow(appendWormAuditSchema, body);
    return this.service.appendWormAuditEntry(dto);
  }

  @Post('reports/query')
  @ApiOperation({ summary: 'Execute an allowlisted RLS-scoped read-only dynamic report query' })
  @ApiBody({ type: ReadOnlyReportQueryDto })
  runReportQuery(@Body() body: unknown) {
    const dto = parseOrThrow(readOnlyReportQuerySchema, body);
    return this.service.runReadOnlyReportQuery({
      ...dto,
      limit: dto.limit ?? 50,
      offset: dto.offset ?? 0,
    });
  }
}
