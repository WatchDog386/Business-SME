import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type AccountingAccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';

export interface AccountingJournalLine {
  accountCode: string;
  accountName: string;
  accountType: AccountingAccountType;
  debit: number;
  credit: number;
}

@Entity('accounting_journal_entries')
@Index(['businessId', 'transactionDate'])
export class AccountingJournalEntry extends BaseEntity {
  @Column({ type: 'uuid' })
  businessId: string;

  @Column({ type: 'timestamptz' })
  transactionDate: Date;

  @Column({ type: 'varchar', length: 100, nullable: true })
  reference: string | null;

  @Column({ type: 'varchar', length: 180 })
  description: string;

  /** Immutable, balanced debit and credit lines for this journal entry. */
  @Column({ type: 'simple-json' })
  lines: AccountingJournalLine[];

  @Column({ type: 'uuid', nullable: true })
  createdById: string | null;
}
