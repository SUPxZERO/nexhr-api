import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AllowAuthenticated,
  CurrentTenant,
  CurrentUser,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import type { RbacContext } from '../../../common/guards/rbac.guard';
import {
  SearchService,
  type GlobalSearchResult,
} from '../services/search.service';
import {
  SEARCH_ENTITY_TYPES,
  SearchQueryDto,
  SearchResponseDto,
  type SearchEntityType,
} from './dto/search.dto';

const ALLOWED_TYPE_SET = new Set<string>(SEARCH_ENTITY_TYPES);
const MAX_TYPES_CSV_LENGTH = 200;
const MAX_REPORTED_INVALID_TYPES = 5;
const MAX_INVALID_TOKEN_DISPLAY_LENGTH = 32;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

interface SearchRequestLike {
  rbacContext?: RbacContext;
}

function sanitizeInvalidTypeToken(token: string): string {
  const clean = token.replace(CONTROL_CHARS_RE, '').trim();
  return clean.length > MAX_INVALID_TOKEN_DISPLAY_LENGTH
    ? `${clean.slice(0, MAX_INVALID_TOKEN_DISPLAY_LENGTH)}…`
    : clean;
}

export function parseSearchTypesCsv(
  rawTypes?: string,
): SearchEntityType[] | undefined {
  if (rawTypes === undefined || rawTypes === null) {
    return undefined;
  }
  if (typeof rawTypes !== 'string') {
    throw new BadRequestException('Query parameter "types" must be a string.');
  }
  if (rawTypes.length > MAX_TYPES_CSV_LENGTH) {
    throw new BadRequestException(
      `Query parameter "types" must not exceed ${MAX_TYPES_CSV_LENGTH} characters.`,
    );
  }
  if (rawTypes.trim().length === 0) {
    return undefined;
  }

  const parsed: SearchEntityType[] = [];
  const invalid: string[] = [];

  for (const token of rawTypes.split(',')) {
    const value = token.trim();
    if (!value) continue;
    if (ALLOWED_TYPE_SET.has(value)) {
      parsed.push(value as SearchEntityType);
    } else {
      invalid.push(sanitizeInvalidTypeToken(value));
    }
  }

  if (invalid.length > 0) {
    const preview = invalid.slice(0, MAX_REPORTED_INVALID_TYPES).join(', ');
    const suffix =
      invalid.length > MAX_REPORTED_INVALID_TYPES
        ? ` (+${invalid.length - MAX_REPORTED_INVALID_TYPES} more)`
        : '';
    throw new BadRequestException(
      `Invalid search entity type(s): ${preview}${suffix}. Allowed values: ${SEARCH_ENTITY_TYPES.join(', ')}.`,
    );
  }

  if (parsed.length === 0) {
    throw new BadRequestException(
      `Query parameter "types" must include at least one valid entity type. Allowed values: ${SEARCH_ENTITY_TYPES.join(', ')}.`,
    );
  }

  return Array.from(new Set(parsed));
}

@ApiTags('search')
@ApiBearerAuth()
@ApiCookieAuth('cookieAuth')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@ApiBadRequestResponse({ type: ProblemDetailsDto })
@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  @AllowAuthenticated()
  @Throttle({ default: { ttl: 60000, limit: 60 } })
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Global omnibox search across RBAC-authorized tenant entities (Ctrl+K)',
  })
  @ApiQuery({ name: 'q', required: true, type: String })
  @ApiQuery({
    name: 'types',
    required: false,
    type: String,
    description: `CSV allowlist: ${SEARCH_ENTITY_TYPES.join(',')}`,
  })
  @ApiQuery({
    name: 'limitPerType',
    required: false,
    type: Number,
    description: 'Default 5, max 10',
  })
  @ApiOkResponse({ type: SearchResponseDto })
  async search(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() request: SearchRequestLike,
    @Query() queryDto: SearchQueryDto,
  ): Promise<GlobalSearchResult> {
    const resolvedTenantId = typeof tenantId === 'string' ? tenantId.trim() : '';
    if (!resolvedTenantId) {
      throw new ForbiddenException(
        'Active tenant context is required for global search.',
      );
    }

    const resolvedUserId =
      typeof user?.userId === 'string' ? user.userId.trim() : '';
    if (!resolvedUserId) {
      throw new ForbiddenException('Authenticated user context is required.');
    }

    if (
      typeof user?.tenantId === 'string' &&
      user.tenantId.trim().length > 0 &&
      user.tenantId.trim() !== resolvedTenantId
    ) {
      throw new ForbiddenException(
        'Active tenant context does not match authenticated session tenant.',
      );
    }

    const rbacContext = request?.rbacContext;
    if (
      typeof rbacContext?.actorUserId === 'string' &&
      rbacContext.actorUserId.trim().length > 0 &&
      rbacContext.actorUserId.trim() !== resolvedUserId
    ) {
      throw new ForbiddenException(
        'RBAC actor context mismatch detected for global search.',
      );
    }

    if (typeof queryDto?.q !== 'string') {
      throw new BadRequestException('Query parameter "q" must be a string.');
    }

    const types = parseSearchTypesCsv(queryDto.types);
    const rawLimit = queryDto.limitPerType;
    if (
      rawLimit !== undefined &&
      (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 10)
    ) {
      throw new BadRequestException(
        'Query parameter "limitPerType" must be an integer between 1 and 10.',
      );
    }

    return this.searchService.search({
      tenantId: resolvedTenantId,
      actorUserId: resolvedUserId,
      actorEmployeeId: rbacContext?.actorEmployeeId ?? null,
      actorBranchId: rbacContext?.actorBranchId ?? null,
      actorDepartmentId: rbacContext?.actorDepartmentId ?? null,
      query: queryDto.q,
      types,
      limitPerType: rawLimit,
    });
  }
}
