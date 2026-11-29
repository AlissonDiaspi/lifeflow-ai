import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { MemoryModule } from '../memory/memory.module';
import { CalendarModule } from '../calendar/calendar.module';
import { TasksService } from './tasks.service';
import { TaskSeriesService } from './task-series.service';
import { ProductivityCommands } from './productivity-commands.service';
import { ProductivityPlanner } from './productivity-planner.service';
import { ProductivityWorker } from './productivity.worker';
import { TasksController } from './tasks.controller';
import { ProductivityToolsController } from './productivity-tools.controller';
@Module({
  imports: [PrismaModule, AuthModule, MemoryModule, CalendarModule],
  controllers: [TasksController, ProductivityToolsController],
  providers: [
    TasksService,
    TaskSeriesService,
    ProductivityCommands,
    ProductivityPlanner,
    ProductivityWorker,
  ],
  exports: [TasksService, ProductivityCommands, ProductivityPlanner],
})
export class TasksModule {}
