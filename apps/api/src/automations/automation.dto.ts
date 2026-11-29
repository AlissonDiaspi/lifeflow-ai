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
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Optional } from '../tasks/tasks.dto';

export class AutomationConditionsDto {
  @Optional() @IsBoolean() unreadOnly?: boolean;
  @Optional() @IsBoolean() importantOnly?: boolean;
  @Optional()
  @IsIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT'])
  minimumPriority?: string;
  @Optional() @IsInt() @Min(1) @Max(90) dueWithinDays?: number;
}
export class AutomationCreateDto {
  @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @IsIn(['SCHEDULE', 'GMAIL_DEADLINE', 'CALENDAR_CHANGED']) trigger!: string;
  @IsIn(['EMAIL_DIGEST', 'WEEKLY_PLAN', 'CHECK_CONFLICTS', 'SUGGEST_TASK'])
  action!: string;
  @Optional() @IsString() @MaxLength(80) timezone?: string;
  @Optional() @IsIn(['DAILY', 'WEEKLY']) frequency?: string;
  @Optional() @IsInt() @Min(0) @Max(23) hour?: number;
  @Optional() @IsInt() @Min(0) @Max(59) minute?: number;
  @Optional() @IsInt() @Min(0) @Max(6) weekday?: number;
  @Optional() @IsUUID() accountId?: string;
  @Optional()
  @ValidateNested()
  @Type(() => AutomationConditionsDto)
  conditions?: AutomationConditionsDto;
}
export class AutomationToggleDto {
  @IsBoolean() enabled!: boolean;
}
export class AutomationRunDto {
  @IsString() @MinLength(8) @MaxLength(100) idempotencyKey!: string;
}
export class AutomationDecisionDto {
  @IsBoolean() approved!: boolean;
}
export class AutomationRecheckDto {
  @IsUUID() sourceId!: string;
}
