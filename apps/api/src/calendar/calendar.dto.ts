import {
  IsString,
  MinLength,
  MaxLength,
  IsIn,
  IsInt,
  Min,
  Max,
  IsBoolean,
  IsUUID,
  IsArray,
  ArrayMaxSize,
  ArrayUnique,
  IsOptional,
  IsDefined,
  IsObject,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Optional } from '../tasks/tasks.dto';
export class CalendarRecurrenceDto {
  @IsIn(['DAILY', 'WEEKLY', 'MONTHLY']) frequency!: string;
  @Optional() @IsInt() @Min(1) @Max(365) interval?: number;
  @Optional()
  @IsArray()
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays?: number[];
  @Optional() @IsInt() @Min(1) @Max(365) count?: number;
  @Optional() @IsString() @MinLength(10) @MaxLength(40) until?: string;
}
export class CalendarEventDto {
  @Optional() @IsIn(['private', 'default']) visibility?: string;
  @IsString() @MinLength(1) @MaxLength(300) title!: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(500) location?: string | null;
  @IsString() @MinLength(10) @MaxLength(40) start!: string;
  @IsString() @MinLength(10) @MaxLength(40) end!: string;
  @Optional() @IsString() @MaxLength(80) timezone?: string;
  @Optional() @IsBoolean() allDay?: boolean;
  @Optional() @IsIn(['opaque', 'transparent']) transparency?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => CalendarRecurrenceDto)
  recurrence?: CalendarRecurrenceDto | null;
  @Optional()
  @IsArray()
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(40320, { each: true })
  reminderMinutes?: number[];
}
export class CalendarPatchDto {
  @Optional() @IsString() @MinLength(1) @MaxLength(300) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(500) location?: string | null;
  @Optional() @IsString() @MinLength(10) @MaxLength(40) start?: string;
  @Optional() @IsString() @MinLength(10) @MaxLength(40) end?: string;
  @Optional() @IsString() @MaxLength(80) timezone?: string;
  @Optional() @IsBoolean() allDay?: boolean;
  @Optional() @IsIn(['opaque', 'transparent']) transparency?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => CalendarRecurrenceDto)
  recurrence?: CalendarRecurrenceDto | null;
  @Optional()
  @IsArray()
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(40320, { each: true })
  reminderMinutes?: number[];
}
export class CalendarCreateDto {
  @IsUUID() calendarId!: string;
  @IsDefined()
  @ValidateNested()
  @Type(() => CalendarEventDto)
  event!: CalendarEventDto;
  @Optional() @IsBoolean() allowConflict?: boolean;
}
export class CalendarUpdateDto {
  @IsUUID() calendarId!: string;
  @IsString() @MinLength(1) @MaxLength(1024) eventId!: string;
  @IsDefined()
  @ValidateNested()
  @Type(() => CalendarPatchDto)
  changes!: CalendarPatchDto;
  @Optional() @IsIn(['EVENT', 'INSTANCE', 'SERIES']) scope?: string;
  @Optional() @IsBoolean() allowConflict?: boolean;
}
export class CalendarDeleteDto {
  @IsUUID() calendarId!: string;
  @IsString() @MinLength(1) @MaxLength(1024) eventId!: string;
  @Optional() @IsIn(['EVENT', 'INSTANCE', 'SERIES']) scope?: string;
}
export class CalendarSourceDto {
  @IsUUID() calendarId!: string;
  @IsUUID() sourceId!: string;
  @IsString() @MinLength(10) @MaxLength(40) start!: string;
  @Optional() @IsString() @MinLength(10) @MaxLength(40) end?: string;
  @Optional() @IsString() @MaxLength(80) timezone?: string;
  @Optional() @IsString() @MinLength(1) @MaxLength(300) title?: string;
  @Optional() @IsInt() @Min(0) @Max(9) index?: number;
  @Optional() @IsBoolean() allowConflict?: boolean;
}
export class CalendarProposalDto {
  @IsString() @MaxLength(50) tool!: string;
  @IsObject() args!: Record<string, unknown>;
  @Optional() @IsUUID() conversationId?: string;
}
export class CalendarSelectionDto {
  @IsBoolean() enabled!: boolean;
}
