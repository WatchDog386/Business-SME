import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { AccountingAccountType } from '../entities/accounting-journal-entry.entity';

const ACCOUNT_TYPES: AccountingAccountType[] = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];

export class AccountingJournalLineInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  accountCode: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  accountName: string;

  @IsIn(ACCOUNT_TYPES)
  accountType: AccountingAccountType;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  debit: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  credit: number;
}

export class CreateAccountingJournalDto {
  @IsDateString()
  transactionDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  description: string;

  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AccountingJournalLineInputDto)
  lines: AccountingJournalLineInputDto[];
}
