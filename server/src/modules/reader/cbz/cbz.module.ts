import { Module } from '@nestjs/common';
import { CommonModule } from '../../../common/common.module';
import { BookModule } from '../../book/book.module';
import { CbzController } from './cbz.controller';
import { CbzService } from './cbz.service';

@Module({
  imports: [CommonModule, BookModule],
  controllers: [CbzController],
  providers: [CbzService],
})
export class CbzModule {}
