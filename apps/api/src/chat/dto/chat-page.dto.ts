import { Type } from 'class-transformer';
import { IsInt, Min, Max } from 'class-validator';
export class ChatPageDto {
  @Type(() => Number) @IsInt() @Min(0) @Max(10000) offset = 0;
}
