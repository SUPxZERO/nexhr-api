import { Global, Module } from '@nestjs/common';
import { FieldEncryptionService } from './field-encryption.service';

@Global()
@Module({
  providers: [
    {
      provide: FieldEncryptionService,
      useFactory: () => new FieldEncryptionService(),
    },
  ],
  exports: [FieldEncryptionService],
})
export class CryptoModule {}
