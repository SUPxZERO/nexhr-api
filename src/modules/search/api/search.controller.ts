import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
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

interface SearchRequestLike {
  rbacContext?: RbacContext;
}

export function parseSearchTypesCsv(
  rawTypes?: string,
): SearchEntityType[] | undefined {
  if (!rawTypes || rawTypes.trim().length === 0) {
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
      invalid.push(value);
    }
  }

  if (invalid.length > 0) {
    throw new BadRequestException(
      `Invalid search entity type(s): ${invalid.join(', ')}. Allowed values: ${SEARCH_ENTITY_TYPES.join(', ')}.`,
    );
  }

  return parsed.length > 0 ? Array.from(new Set(parsed)) : undefined;
}

@ApiTags('search')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@ApiBadRequestResponse({ type: ProblemDetailsDto })
@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  @AllowAuthenticated()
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
    if (!tenantId) {
      throw new ForbiddenException(
        'Active tenant context is required for global search.',
      );
    }
    if (!user?.userId) {
      throw new ForbiddenException('Authenticated user context is required.');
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

    const rbacContext = request?.rbacContext;
    return this.searchService.search({
      tenantId,
      actorUserId: rbacContext?.actorUserId ?? user.userId,
      actorEmployeeId: rbacContext?.actorEmployeeId ?? null,
      actorBranchId: rbacContext?.actorBranchId ?? null,
      actorDepartmentId: rbacContext?.actorDepartmentId ?? null,
      query: queryDto.q,
      types,
      limitPerType: rawLimit,
    });
  }
}
