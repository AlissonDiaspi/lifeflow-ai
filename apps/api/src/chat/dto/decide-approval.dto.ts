
import { IsBoolean } from 'class-validator';

export class DecideApprovalDto {
  @IsBoolean()
  approved!: boolean;
}
