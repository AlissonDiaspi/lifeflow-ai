import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { TasksModule } from '../tasks/tasks.module';
import { CalendarModule } from '../calendar/calendar.module';
import { MemoryModule } from '../memory/memory.module';
import { CentralPlanner } from './central-planner.service';
import { AssistantController } from './assistant.controller';
import { AssistantToolsController } from './assistant-tools.controller';
@Module({
  imports: [
    PrismaModule,
    AuthModule,
    TasksModule,
    CalendarModule,
    MemoryModule,
  ],
  providers: [CentralPlanner],
  controllers: [AssistantController, AssistantToolsController],
  exports: [CentralPlanner],
})
export class AssistantModule {}
