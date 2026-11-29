import {
  IsDefined,
  IsString,
  MinLength,
  MaxLength,
  IsIn,
  IsOptional,
  IsInt,
  Min,
  Max,
  IsBoolean,
  IsUUID,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
  IsISO8601,
  Matches,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
export const Optional = () =>
  ValidateIf((_o: unknown, value: unknown) => value !== undefined);
const offsetDate = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/;
export class TaskTemplateDto {
  @IsString() @MinLength(1) @MaxLength(300) title!: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @Optional() @IsIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT']) priority?: string;
  @IsOptional() @IsUUID() categoryId?: string | null;
  @Optional() @IsString() @MinLength(1) @MaxLength(80) categoryName?: string;
  @Optional() @IsInt() @Min(5) @Max(480) estimateMinutes?: number;
  @Optional() @IsBoolean() isPrivate?: boolean;
}
export class CreateTaskDto extends TaskTemplateDto {
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(offsetDate) dueAt?:
    string | null;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(offsetDate) remindAt?:
    string | null;
  @Optional()
  @IsIn(['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'])
  status?: string;
}
export class UpdateTaskDto {
  @IsInt() @Min(1) version!: number;
  @Optional() @IsString() @MinLength(1) @MaxLength(300) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @Optional() @IsIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT']) priority?: string;
  @Optional()
  @IsIn(['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'])
  status?: string;
  @IsOptional() @IsUUID() categoryId?: string | null;
  @Optional() @IsString() @MinLength(1) @MaxLength(80) categoryName?: string;
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(offsetDate) dueAt?:
    string | null;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(offsetDate) remindAt?:
    string | null;
  @Optional() @IsInt() @Min(5) @Max(480) estimateMinutes?: number;
  @Optional() @IsBoolean() isPrivate?: boolean;
}
export class RecurrenceDto {
  @IsIn(['DAILY', 'WEEKLY', 'MONTHLY']) frequency!: string;
  @Optional() @IsInt() @Min(1) @Max(365) interval?: number;
  @Optional() @IsString() @MaxLength(80) timezone?: string;
  @Optional()
  @IsArray()
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays?: number[];
  @IsISO8601({ strict: true }) @Matches(offsetDate) startsAt!: string;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(offsetDate) until?:
    string | null;
  @Optional() @IsInt() @Min(0) @Max(10080) reminderMinutesBefore?: number;
}
export class CreateSeriesDto extends RecurrenceDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => TaskTemplateDto)
  task!: TaskTemplateDto;
}
export class UpdateSeriesDto {
  @IsInt() @Min(1) version!: number;
  @Optional() @IsBoolean() isActive?: boolean;
  @Optional()
  @ValidateNested()
  @Type(() => TaskTemplateDto)
  task?: TaskTemplateDto;
  @Optional()
  @ValidateNested()
  @Type(() => RecurrenceDto)
  recurrence?: RecurrenceDto;
}
export class RoutineStepDto extends TaskTemplateDto {
  @Optional() @IsInt() @Min(0) @Max(1440) offsetMinutes?: number;
}
export class CreateRoutineDto extends RecurrenceDto {
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RoutineStepDto)
  steps!: RoutineStepDto[];
}
export class UpdateRoutineDto {
  @IsInt() @Min(1) version!: number;
  @Optional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @Optional() @IsBoolean() isActive?: boolean;
}
export class TaskCategoryDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsOptional() @Matches(/^#[0-9a-f]{6}$/i) color?: string | null;
}
export class SourceTaskDto {
  @IsIn(['GMAIL', 'DOCUMENT', 'MEMORY', 'CONVERSATION']) kind!: string;
  @IsUUID() id!: string;
  @Optional() @IsInt() @Min(0) @Max(9) index?: number;
  @Optional() @IsString() @MinLength(1) @MaxLength(300) title?: string;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(offsetDate) dueAt?:
    string | null;
  @Optional() @IsIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT']) priority?: string;
  @Optional() @IsBoolean() isPrivate?: boolean;
}
export class ProductivitySettingsDto {
  @Optional() @IsString() @MaxLength(80) timezone?: string;
  @Optional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) workStart?: string;
  @Optional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) workEnd?: string;
  @Optional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  workdays?: number[];
  @Optional() @IsInt() @Min(15) @Max(720) dailyMinutes?: number;
}
