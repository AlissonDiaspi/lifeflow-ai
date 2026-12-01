import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
export class DeleteAccountDto {
  @IsString() @MinLength(1) @MaxLength(128) password!: string;
  @IsIn(['DELETE_MY_ACCOUNT']) confirmation!: 'DELETE_MY_ACCOUNT';
}
