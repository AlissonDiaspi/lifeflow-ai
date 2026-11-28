import {
  IsString,
  MinLength,
  MaxLength,
  IsIn,
  IsOptional,
  IsArray,
  ArrayMaxSize,
  ArrayMinSize,
  IsUUID,
} from 'class-validator';
export class DocumentQueryDto {
  @IsString() @MinLength(1) @MaxLength(1000) query!: string;
  @IsOptional() @IsIn(['text', 'semantic', 'hybrid']) mode?:
    'text' | 'semantic' | 'hybrid';
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  documentIds?: string[];
}
export class CompareDocumentsDto {
  @IsString() @MinLength(1) @MaxLength(1000) query!: string;
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(5)
  @IsUUID('4', { each: true })
  documentIds!: string[];
}
