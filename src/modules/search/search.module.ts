import { Module } from '@nestjs/common';
import { SearchController } from './api/search.controller';
import { SEARCH_REPOSITORY } from './data-access/interfaces/search.repository.interface';
import { PrismaSearchRepository } from './data-access/prisma/prisma-search.repository';
import { SearchService } from './services/search.service';

@Module({
  controllers: [SearchController],
  providers: [
    SearchService,
    {
      provide: SEARCH_REPOSITORY,
      useClass: PrismaSearchRepository,
    },
  ],
  exports: [SearchService, SEARCH_REPOSITORY],
})
export class SearchModule {}
