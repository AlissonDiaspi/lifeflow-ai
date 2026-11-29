import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { CalendarModule } from '../calendar/calendar.module';
import { TasksModule } from '../tasks/tasks.module';
import { AutomationsService } from './automations.service';
import { AutomationActions } from './automation-actions.service';
import { AutomationWorker } from './automation.worker';
import { AutomationsController } from './automations.controller';
import { AutomationCommands } from './automation-commands.service';
import { AutomationToolsController } from './automation-tools.controller';
@Module({
  imports: [PrismaModule, AuthModule, CalendarModule, TasksModule],
  controllers: [AutomationsController, AutomationToolsController],
  providers: [
    AutomationsService,
    AutomationActions,
    AutomationWorker,
    AutomationCommands,
  ],
  exports: [AutomationsService, AutomationCommands],
})
export class AutomationsModule {}
