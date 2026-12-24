import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClsModule } from 'nestjs-cls';
import { PrismaModule } from '../core/prisma/prisma.module';

/**
 * Lean bootstrap module for `nexhr-device-gateway`.
 * Intentionally excludes AppModule (no JWT/PII encryption secrets required).
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClsModule.forRoot({ global: true }),
    PrismaModule,
  ],
})
export class DeviceGatewayModule {}
