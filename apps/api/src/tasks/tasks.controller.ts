import {
  Controller,
  UseGuards,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  ParseIntPipe,
  BadRequestException,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/jwt-payload';
import { TasksService } from './tasks.service';
import { TaskSeriesService } from './task-series.service';
import { ProductivityPlanner } from './productivity-planner.service';
import { ProductivityWorker } from './productivity.worker';
import { ProductivityCommands } from './productivity-commands.service';
import {
  CreateTaskDto,
  UpdateTaskDto,
  SourceTaskDto,
  TaskCategoryDto,
  ProductivitySettingsDto,
  CreateSeriesDto,
  UpdateSeriesDto,
  CreateRoutineDto,
  UpdateRoutineDto,
} from './tasks.dto';
@Controller('tasks')
@UseGuards(JwtAuthGuard)
@SkipThrottle({ auth: true })
export class TasksController {
  constructor(
    private readonly tasks: TasksService,
    private readonly series: TaskSeriesService,
    private readonly planner: ProductivityPlanner,
    private readonly worker: ProductivityWorker,
    private readonly commands: ProductivityCommands,
  ) {}
  @Get() list(
    @CurrentUser() u: AuthenticatedUser,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
    @Query('categoryId') categoryId?: string,
    @Query('overdue') overdue?: string,
    @Query('offset') offset?: string,
    @Query('query') query?: string,
  ) {
    if (overdue !== undefined && !['true', 'false'].includes(overdue))
      throw new BadRequestException('Invalid overdue flag');
    return this.tasks.list(u.id, {
      status,
      priority,
      categoryId,
      overdue: overdue === 'true',
      offset: offset === undefined ? 0 : Number(offset),
      query,
    });
  }
  @Post() create(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: CreateTaskDto,
  ) {
    return this.tasks.create(u.id, dto);
  }
  @Get('history') history(
    @CurrentUser() u: AuthenticatedUser,
    @Query('taskRef') ref?: string,
    @Query('offset') offset?: string,
  ) {
    return this.tasks.history(
      u.id,
      ref,
      offset === undefined ? 0 : Number(offset),
    );
  }
  @Get('categories') categories(@CurrentUser() u: AuthenticatedUser) {
    return this.tasks.categories(u.id);
  }
  @Post('categories') categoryCreate(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: TaskCategoryDto,
  ) {
    return this.tasks.categoryCreate(u.id, dto);
  }
  @Patch('categories/:id') categoryUpdate(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: TaskCategoryDto,
  ) {
    return this.tasks.categoryUpdate(u.id, id, dto);
  }
  @Delete('categories/:id') categoryDelete(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.tasks.categoryDelete(u.id, id);
  }
  @Get('settings') settings(@CurrentUser() u: AuthenticatedUser) {
    return this.tasks.settings(u.id);
  }
  @Patch('settings') configure(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: ProductivitySettingsDto,
  ) {
    return this.tasks.configure(u.id, dto);
  }
  @Get('plan') plan(
    @CurrentUser() u: AuthenticatedUser,
    @Query('period') period?: string,
    @Query('start') start?: string,
  ) {
    return this.planner.plan(u.id, period, start);
  }
  @Get('notifications') notifications(@CurrentUser() u: AuthenticatedUser) {
    return this.worker.notifications(u.id);
  }
  @Patch('notifications/:id/read') read(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.worker.read(u.id, id);
  }
  @Post('from-source') fromSource(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: SourceTaskDto,
  ) {
    return this.tasks.fromSource(u.id, dto);
  }
  @Get('series') seriesList(@CurrentUser() u: AuthenticatedUser) {
    return this.series.list(u.id);
  }
  @Post('series') seriesCreate(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: CreateSeriesDto,
  ) {
    return this.series.create(u.id, dto);
  }
  @Patch('series/:id') seriesUpdate(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateSeriesDto,
  ) {
    return this.series.update(u.id, id, dto);
  }
  @Delete('series/:id') seriesDelete(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Query('version', ParseIntPipe) version: number,
  ) {
    return this.series.remove(u.id, id, version);
  }
  @Get('routines') routines(@CurrentUser() u: AuthenticatedUser) {
    return this.series.routines(u.id);
  }
  @Post('routines') routineCreate(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: CreateRoutineDto,
  ) {
    return this.series.routineCreate(u.id, dto);
  }
  @Patch('routines/:id') routineUpdate(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateRoutineDto,
  ) {
    return this.series.routineUpdate(u.id, id, dto);
  }
  @Delete('routines/:id') routineDelete(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Query('version', ParseIntPipe) version: number,
  ) {
    return this.series.routineRemove(u.id, id, version);
  }
  @Get('approvals/:id/preview') preview(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.commands.preview(u.id, id);
  }
  @Get('approvals/:id/receipt') receipt(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.commands.receipt(u.id, id);
  }
  @Get(':id') get(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.tasks.get(u.id, id);
  }
  @Patch(':id') update(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateTaskDto,
  ) {
    return this.tasks.update(u.id, id, dto);
  }
  @Delete(':id') remove(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Query('version', ParseIntPipe) version: number,
  ) {
    return this.tasks.remove(u.id, id, version);
  }
}
