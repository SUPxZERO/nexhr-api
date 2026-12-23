import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

export interface HealthResponse {
  status: 'ok';
  service: 'nexhr-api';
  timestamp: string;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  @Get()
  @ApiOperation({ summary: 'Service liveness health check' })
  @ApiResponse({ status: 200, description: 'API service is healthy' })
  getHealth(): HealthResponse {
    return {
      status: 'ok',
      service: 'nexhr-api',
      timestamp: new Date().toISOString(),
    };
  }
}
