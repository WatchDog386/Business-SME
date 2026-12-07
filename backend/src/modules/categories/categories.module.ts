import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Category } from './entities/category.entity';
import { CategoriesService } from './categories.service';
import { CategoriesController } from './categories.controller';
import { AuditModule } from '../audit/audit.module';
import { Expense } from '../expenses/entities/expense.entity';
import { RecurringExpense } from '../recurring-expenses/entities/recurring-expense.entity';
import { Budget } from '../budgets/entities/budget.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Category, Expense, RecurringExpense, Budget]), AuditModule],
  providers: [CategoriesService],
  controllers: [CategoriesController],
  exports: [CategoriesService, TypeOrmModule],
})
export class CategoriesModule {}
