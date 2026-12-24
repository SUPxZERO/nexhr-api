import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * RFC 9457 Problem Details error item for OpenAPI/Swagger documentation.
 */
export class ProblemDetailsErrorDto {
  @ApiPropertyOptional({ type: String, nullable: true, example: 'email' })
  field?: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'INVALID_FORMAT' })
  code?: string;

  @ApiProperty({ type: String, example: 'Invalid email address.' })
  message!: string;
}

/**
 * RFC 9457 Problem Details response body for OpenAPI/Swagger documentation.
 */
export class ProblemDetailsDto {
  @ApiProperty({
    type: String,
    example: 'https://docs.nexhr.io/problems/http-403',
  })
  type!: string;

  @ApiProperty({ type: String, example: 'FORBIDDEN' })
  title!: string;

  @ApiProperty({ type: Number, example: 403 })
  status!: number;

  @ApiProperty({
    type: String,
    example: 'Access denied (DENIED_EXPLICIT_RULE) for payroll:cycles:approve.',
  })
  detail!: string;

  @ApiProperty({ type: String, example: '/api/v1/payroll/cycles/123/approve' })
  instance!: string;

  @ApiPropertyOptional({ type: [ProblemDetailsErrorDto] })
  errors?: ProblemDetailsErrorDto[];
}
