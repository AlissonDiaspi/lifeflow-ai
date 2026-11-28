import {
  IsString,
  IsOptional,
  IsIn,
  MaxLength,
  MinLength,
  IsNumber,
  Min,
  Max,
  IsBoolean,
  IsISO8601,
  IsUUID,
  IsInt,
  ValidateIf,
} from 'class-validator';
import { MEMORY_KINDS, type MemoryKind } from './memory-policy';
const Optional = () =>
  ValidateIf((_object: unknown, value: unknown) => value !== undefined);
export class CreateMemoryDto {
  @IsString() @MinLength(8) @MaxLength(2000) content!: string;
  @IsIn(MEMORY_KINDS) kind!: MemoryKind;
  @Optional() @IsString() @MinLength(1) @MaxLength(120) key?: string;
  @Optional() @IsNumber() @Min(0) @Max(1) importance?: number;
  @Optional() @IsBoolean() isPrivate?: boolean;
  @Optional() @IsISO8601({ strict: true }) expiresAt?: string;
  @Optional() @IsUUID() sourceConversationId?: string;
}
export class UpdateMemoryDto {
  @IsInt() @Min(1) version!: number;
  @Optional() @IsString() @MinLength(8) @MaxLength(2000) content?: string;
  @Optional() @IsNumber() @Min(0) @Max(1) importance?: number;
  @Optional() @IsBoolean() isPrivate?: boolean;
  @IsOptional() @IsISO8601({ strict: true }) expiresAt?: string | null;
}
export class MemorySettingsDto {
  @Optional() @IsBoolean() enabled?: boolean;
  @Optional() @IsBoolean() automaticCapture?: boolean;
}
export class MemorySearchDto {
  @IsString() @MinLength(1) @MaxLength(1000) query!: string;
  @Optional() @IsIn(['text', 'semantic', 'hybrid']) mode?:
    'text' | 'semantic' | 'hybrid';
}
export class ResolveMemoryDto {
  @IsInt() @Min(1) version!: number;
}
