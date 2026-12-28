import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  SEARCH_ENTITY_TYPES,
  type SearchEntityType,
} from '../../data-access/interfaces/search.repository.interface';

export { SEARCH_ENTITY_TYPES, type SearchEntityType };

export class SearchQueryDto {
  @ApiProperty({
    type: String,
    minLength: 2,
    maxLength: 120,
    description: 'Bilingual search query (Khmer / English).',
    example: 'សុភា',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  q!: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 200,
    description: `Optional CSV allowlist of entity types: ${SEARCH_ENTITY_TYPES.join(',')}`,
    example: 'employees,departments',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  types?: string;

  @ApiPropertyOptional({
    type: Number,
    default: 5,
    minimum: 1,
    maximum: 10,
    description: 'Maximum number of results returned per entity group.',
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  limitPerType?: number = 5;
}

export class SearchItemDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  title!: string;

  @ApiPropertyOptional({ type: String })
  subtitle?: string;

  @ApiProperty({ type: String })
  href!: string;

  @ApiPropertyOptional({ type: String })
  badge?: string;
}

export class SearchGroupDto {
  @ApiProperty({ type: String, enum: SEARCH_ENTITY_TYPES })
  entityType!: SearchEntityType;

  @ApiProperty({ type: Number })
  totalEstimate!: number;

  @ApiProperty({ type: [SearchItemDto] })
  items!: SearchItemDto[];
}

export class SearchResponseDto {
  @ApiProperty({ type: String })
  query!: string;

  @ApiProperty({ type: String })
  normalizedQuery!: string;

  @ApiProperty({ type: [SearchGroupDto] })
  groups!: SearchGroupDto[];

  @ApiProperty({ type: Number })
  tookMs!: number;
}
