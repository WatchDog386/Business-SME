import {
  Column,
  Entity,
  Index,
  Unique,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export const CATEGORY_TYPES = ['PRODUCT', 'SERVICE', 'EXPENSE', 'SALE'] as const;

@Entity('categories')
@Unique(['businessId', 'type', 'name'])
@Unique(['businessId', 'type', 'accountCode'])
@Index(['businessId', 'type'])
export class Category extends BaseEntity {
  @Column({ type: 'uuid' })
  businessId: string;

  @Column({ type: 'simple-enum', enum: CATEGORY_TYPES })
  type: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  /** Stable chart-of-accounts code for expense categories. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  accountCode: string | null;

  /** Parent expense category; kept null for other category types and top-level groups. */
  @Column({ type: 'uuid', nullable: true })
  parentId: string | null;
}
