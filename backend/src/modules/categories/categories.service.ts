import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Category } from './entities/category.entity';
import { Expense } from '../expenses/entities/expense.entity';
import { RecurringExpense } from '../recurring-expenses/entities/recurring-expense.entity';
import { Budget } from '../budgets/entities/budget.entity';
import { AuditService } from '../audit/audit.service';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto';

/** Common operating expense accounts for small and growing businesses. */
const EXPENSE_CATEGORY_DEFAULTS: Array<[string, string[]]> = [
  ['Cost of sales', ['Stock purchases', 'Raw materials', 'Packaging for products', 'Freight on purchases', 'Subcontracted production', 'Direct labour', 'Inventory write-offs']],
  ['Payroll & people', ['Salaries', 'Casual wages', 'Commissions', 'Employer statutory contributions', 'Staff benefits', 'Recruitment', 'Staff training', 'Protective clothing']],
  ['Rent & premises', ['Shop or office rent', 'Storage rent', 'Service charge', 'Repairs to premises', 'Cleaning services', 'Security services', 'Waste collection']],
  ['Utilities & connectivity', ['Electricity', 'Water', 'Internet', 'Mobile airtime', 'Landline telephone', 'Cloud hosting']],
  ['Transport & delivery', ['Fuel and lubricants', 'Vehicle servicing', 'Vehicle insurance', 'Vehicle licence and inspection', 'Public transport', 'Taxi and ride-hailing', 'Parking and tolls', 'Courier and delivery', 'Freight outwards', 'Travel accommodation', 'Travel meals']],
  ['Marketing & sales', ['Online advertising', 'Print advertising', 'Promotions and discounts', 'Signage and branding', 'Sales commissions', 'Market research', 'Website costs', 'Photography and content']],
  ['Office & administration', ['Office supplies', 'Printing and photocopying', 'Postage', 'Small equipment', 'Subscriptions and software', 'Payment processing fees', 'Bank charges', 'Business phone', 'Laundry and uniforms']],
  ['Professional services', ['Accounting and bookkeeping', 'Legal services', 'Consulting', 'Audit fees', 'IT support', 'Design services', 'Other professional services']],
  ['Insurance', ['Business property insurance', 'Public liability insurance', 'Professional indemnity insurance', 'Motor insurance', 'Employee insurance']],
  ['Licences & compliance', ['Business permits', 'County and municipal licences', 'Regulatory fees', 'Industry membership dues', 'Health and safety compliance', 'Data protection compliance']],
  ['Repairs & maintenance', ['Equipment repairs', 'Computer and phone repairs', 'Furniture repairs', 'Vehicle repairs', 'Routine maintenance', 'Equipment servicing']],
  ['Travel & client costs', ['Client meeting refreshments', 'Business meals', 'Conference fees', 'Trade fair costs', 'Business travel tickets', 'Client entertainment']],
  ['Taxes & statutory costs', ['Non-recoverable VAT', 'Withholding tax expense', 'Payroll tax expense', 'Property rates', 'Other business taxes']],
  ['Finance costs', ['Loan interest', 'Loan arrangement fees', 'Overdraft interest', 'Late payment interest', 'Foreign exchange loss']],
  ['Depreciation & amortisation', ['Equipment depreciation', 'Vehicle depreciation', 'Furniture depreciation', 'Software amortisation', 'Asset impairment']],
  ['Other operating expenses', ['Donations and sponsorships', 'Bad debts written off', 'Small tools', 'Protective and safety supplies', 'Licences for software', 'Uncategorised business expense']],
];

@Injectable()
export class CategoriesService {
  private readonly expenseDefaultTasks = new Map<string, Promise<void>>();

  constructor(
    @InjectRepository(Category)
    private readonly repo: Repository<Category>,
    @InjectRepository(Expense)
    private readonly expenseRepo: Repository<Expense>,
    @InjectRepository(RecurringExpense)
    private readonly recurringRepo: Repository<RecurringExpense>,
    @InjectRepository(Budget)
    private readonly budgetRepo: Repository<Budget>,
    private readonly auditService: AuditService,
  ) {}

  async list(businessId: string, type?: string): Promise<Category[]> {
    if (!type || type === 'EXPENSE') await this.ensureExpenseDefaults(businessId);
    return this.repo.find({
      where: { businessId, ...(type ? { type } : {}) },
      order: { parentId: 'ASC', name: 'ASC' },
    });
  }

  async create(
    businessId: string,
    dto: CreateCategoryDto,
    actorId: string,
  ): Promise<Category> {
    if (dto.parentId) {
      const parent = await this.get(businessId, dto.parentId);
      if (dto.type !== 'EXPENSE' || parent.type !== 'EXPENSE' || parent.parentId) {
        throw new BadRequestException('Expense subcategories must belong to a top-level expense category.');
      }
    }
    const category = this.repo.create({
      businessId,
      name: dto.name,
      type: dto.type,
      parentId: dto.parentId ?? null,
      accountCode: dto.type === 'EXPENSE' ? await this.nextExpenseAccountCode(businessId) : null,
    });
    await this.repo.save(category);
    await this.auditService.log({
      businessId,
      userId: actorId,
      action: 'CATEGORY_CREATED',
      entity: 'category',
      entityId: category.id,
      metadata: { name: dto.name, type: dto.type, parentId: dto.parentId ?? null },
    });
    return category;
  }

  async update(
    businessId: string,
    id: string,
    dto: UpdateCategoryDto,
    actorId: string,
  ): Promise<Category> {
    const category = await this.get(businessId, id);
    if (dto.name !== undefined) category.name = dto.name;
    await this.repo.save(category);
    await this.auditService.log({
      businessId,
      userId: actorId,
      action: 'CATEGORY_UPDATED',
      entity: 'category',
      entityId: id,
      metadata: { ...dto },
    });
    return category;
  }

  async remove(businessId: string, id: string, actorId: string): Promise<void> {
    const category = await this.get(businessId, id);
    if (await this.repo.count({ where: { businessId, parentId: id } })) {
      throw new BadRequestException('Remove this category’s subcategories first.');
    }
    const [hasExpenses, hasRecurring, hasBudget] = await Promise.all([
      this.expenseRepo.exist({ where: { businessId, categoryId: id } }),
      this.recurringRepo.exist({ where: { businessId, categoryId: id } }),
      this.budgetRepo.exist({ where: { businessId, categoryId: id } }),
    ]);
    if (hasExpenses || hasRecurring || hasBudget) {
      throw new BadRequestException('This category is used by expenses, recurring expenses or budgets. Keep it for your accounting history.');
    }
    await this.repo.remove(category);
    await this.auditService.log({
      businessId,
      userId: actorId,
      action: 'CATEGORY_DELETED',
      entity: 'category',
      entityId: id,
    });
  }

  async get(businessId: string, id: string): Promise<Category> {
    const category = await this.repo.findOne({ where: { id, businessId } });
    if (!category) {
      throw new NotFoundException({
        code: 'CATEGORY_NOT_FOUND',
        message: 'Category not found.',
      });
    }
    return category;
  }

  private async ensureExpenseDefaults(businessId: string): Promise<void> {
    const running = this.expenseDefaultTasks.get(businessId);
    if (running) return running;
    const task = this.seedExpenseDefaults(businessId);
    this.expenseDefaultTasks.set(businessId, task);
    try {
      await task;
    } finally {
      if (this.expenseDefaultTasks.get(businessId) === task) {
        this.expenseDefaultTasks.delete(businessId);
      }
    }
  }

  private async seedExpenseDefaults(businessId: string): Promise<void> {
    const current = await this.repo.find({ where: { businessId, type: 'EXPENSE' } });
    const byName = new Map(current.map((category) => [category.name, category]));
    let nextCode = this.maxExpenseAccountCode(current) + 1;
    for (const category of current) {
      if (category.accountCode) continue;
      category.accountCode = String(nextCode++);
      await this.repo.save(category);
    }
    for (const [group, children] of EXPENSE_CATEGORY_DEFAULTS) {
      let parent = byName.get(group);
      if (!parent) {
        parent = await this.repo.save(this.repo.create({
          businessId,
          type: 'EXPENSE',
          name: group,
          parentId: null,
          accountCode: String(nextCode++),
        }));
        byName.set(group, parent);
      }
      for (const name of children) {
        if (byName.has(name)) continue;
        const child = await this.repo.save(this.repo.create({
          businessId,
          type: 'EXPENSE',
          name,
          parentId: parent.id,
          accountCode: String(nextCode++),
        }));
        byName.set(name, child);
      }
    }
  }

  private async nextExpenseAccountCode(businessId: string): Promise<string> {
    const categories = await this.repo.find({ where: { businessId, type: 'EXPENSE' } });
    return String(this.maxExpenseAccountCode(categories) + 1);
  }

  private maxExpenseAccountCode(categories: Category[]): number {
    return categories.reduce((max, category) => {
      const value = Number(category.accountCode);
      return Number.isFinite(value) ? Math.max(max, value) : max;
    }, 6000);
  }
}
