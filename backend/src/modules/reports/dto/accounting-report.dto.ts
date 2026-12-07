import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class AccountingReportLineDto {
  @IsString()
  @MaxLength(180)
  label: string;

  @IsString()
  @MaxLength(80)
  value: string;
}

export class AccountingReportSectionDto {
  @IsString()
  @MaxLength(100)
  title: string;

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => AccountingReportLineDto)
  rows: AccountingReportLineDto[];
}

/** Customised report content is sent as plain text for a generated PDF snapshot. */
export class AccountingReportPdfDto {
  @IsString()
  @MaxLength(120)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(140)
  period?: string;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AccountingReportSectionDto)
  sections: AccountingReportSectionDto[];
}
