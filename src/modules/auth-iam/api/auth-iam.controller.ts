import { Controller, Get, Headers } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthIamService } from '../services/auth-iam.service';
import { AuthMeResponseDto, AuthStatusResponseDto } from './dto/auth-iam.dto';

@ApiTags('auth-iam')
@Controller('auth')
export class AuthIamController {
  constructor(private readonly authIamService: AuthIamService) {}

  @Get('status')
  @ApiOperation({ summary: 'Return Auth & IAM module status and policies' })
  @ApiOkResponse({ type: AuthStatusResponseDto })
  getStatus(): AuthStatusResponseDto {
    return this.authIamService.getModuleStatus();
  }

  @Get('me')
  @ApiOperation({
    summary: 'Return current authenticated identity and active tenant roles',
  })
  @ApiOkResponse({ type: AuthMeResponseDto })
  async getMe(
    @Headers('x-tenant-id') tenantId?: string,
    @Headers('x-user-id') userId?: string,
  ): Promise<AuthMeResponseDto> {
    return this.authIamService.getCurrentIdentity(tenantId, userId);
  }
}
