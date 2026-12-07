import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { Sale } from '../sales/entities/sale.entity';
import { SaleItem } from '../sales/entities/sale-item.entity';
import { Expense } from '../expenses/entities/expense.entity';
import { Customer } from '../customers/entities/customer.entity';
import { roundKES } from '../../common/utils/money';
import { todayRangeUtc } from '../../common/utils/dates';
import { Payment } from '../sales/entities/payment.entity';
import { Category } from '../categories/entities/category.entity';
import { CategoriesService } from '../categories/categories.service';
import { AccountingJournalEntry, AccountingJournalLine } from './entities/accounting-journal-entry.entity';
import { CreateAccountingJournalDto } from './dto/accounting-journal.dto';
import { AuditService } from '../audit/audit.service';

const INVENTORY_EXPENSE_CATEGORIES = ['Stock purchases', 'Raw materials', 'Packaging for products', 'Freight on purchases'];

@Injectable()
export class ReportsService {
  constructor(
    @InjectRepository(Sale)
    private readonly saleRepo: Repository<Sale>,
    @InjectRepository(SaleItem)
    private readonly itemRepo: Repository<SaleItem>,
    @InjectRepository(Expense)
    private readonly expenseRepo: Repository<Expense>,
    @InjectRepository(Customer)
    private readonly customerRepo: Repository<Customer>,
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    @InjectRepository(Category)
    private readonly categoryRepo: Repository<Category>,
    @InjectRepository(AccountingJournalEntry)
    private readonly journalRepo: Repository<AccountingJournalEntry>,
    private readonly categoriesService: CategoriesService,
    private readonly auditService: AuditService,
  ) {}

  private resolveRange(from?: string, to?: string, timezone = 'Africa/Nairobi') {
    if (from && to) {
      return { start: new Date(from), end: new Date(to) };
    }
    if (from) {
      const start = new Date(from);
      return { start, end: new Date(start.getTime() + 86400000) };
    }
    return todayRangeUtc(timezone);
  }

  async profitLoss(
    businessId: string,
    from?: string,
    to?: string,
    timezone = 'Africa/Nairobi',
  ) {
    const { start, end } = this.resolveRange(from, to, timezone);
    const [revenue, cogs, expenses, salesCount, revenueByMethod] =
      await Promise.all([
        this.sumSales(businessId, start, end),
        this.sumCogs(businessId, start, end),
        this.sumExpenses(businessId, start, end),
        this.countSales(businessId, start, end),
        this.revenueByMethod(businessId, start, end),
      ]);

    const grossProfit = roundKES(revenue - cogs);
    const netProfit = roundKES(grossProfit - expenses);

    return {
      from: start,
      to: end,
      revenue,
      cogs,
      grossProfit,
      operatingExpenses: expenses,
      netProfit,
      grossMargin: revenue > 0 ? Math.round((grossProfit / revenue) * 100) : 0,
      netMargin: revenue > 0 ? Math.round((netProfit / revenue) * 100) : 0,
      salesCount,
      averageSaleValue: salesCount > 0 ? Math.round(revenue / salesCount) : 0,
      revenueByMethod,
    };
  }

  async dailySummary(
    businessId: string,
    from?: string,
    to?: string,
    timezone = 'Africa/Nairobi',
  ) {
    const { start, end } = this.resolveRange(from, to, timezone);

    const [sales, cogs, expenses] = await Promise.all([
      this.saleRepo
        .createQueryBuilder('sale')
        .select('DATE(sale.created_at)', 'date')
        .addSelect('COALESCE(SUM(sale.total), 0)', 'revenue')
        .where('sale.businessId = :businessId', { businessId })
        .andWhere("sale.payment_status != 'CANCELLED'")
        .andWhere("sale.sale_type != 'ADVANCE'")
        .andWhere('sale.created_at >= :start', { start })
        .andWhere('sale.created_at < :end', { end })
        .groupBy('DATE(sale.created_at)')
        .getRawMany<{ date: string; revenue: string }>(),
      this.itemRepo
        .createQueryBuilder('item')
        .innerJoin('sales', 'sale', 'sale.id = item.saleId')
        .select('DATE(sale.created_at)', 'date')
        .addSelect('COALESCE(SUM(item.cost_price * item.quantity), 0)', 'cogs')
        .where('sale.businessId = :businessId', { businessId })
        .andWhere("sale.payment_status != 'CANCELLED'")
        .andWhere('sale.created_at >= :start', { start })
        .andWhere('sale.created_at < :end', { end })
        .groupBy('DATE(sale.created_at)')
        .getRawMany<{ date: string; cogs: string }>(),
      this.expenseRepo
        .createQueryBuilder('expense')
        .leftJoin('categories', 'category', 'category.id = expense.categoryId')
        .leftJoin('categories', 'parentCategory', 'parentCategory.id = category.parentId')
        .select('DATE(expense.expense_date)', 'date')
        .addSelect('COALESCE(SUM(expense.amount), 0)', 'expenses')
        .where('expense.businessId = :businessId', { businessId })
        .andWhere('(parentCategory.name IS NULL OR parentCategory.name != :costOfSales OR category.name NOT IN (:...inventoryNames))', {
          costOfSales: 'Cost of sales',
          inventoryNames: INVENTORY_EXPENSE_CATEGORIES,
        })
        .andWhere("expense.status = 'APPROVED'")
        .andWhere('expense.expense_date >= :start', { start })
        .andWhere('expense.expense_date < :end', { end })
        .groupBy('DATE(expense.expense_date)')
        .getRawMany<{ date: string; expenses: string }>(),
    ]);

    const byDate = new Map<string, { revenue: number; cogs: number; expenses: number }>();
    for (const row of sales) {
      const entry = byDate.get(row.date) ?? { revenue: 0, cogs: 0, expenses: 0 };
      entry.revenue = Number(row.revenue);
      byDate.set(row.date, entry);
    }
    for (const row of cogs) {
      const entry = byDate.get(row.date) ?? { revenue: 0, cogs: 0, expenses: 0 };
      entry.cogs = Number(row.cogs);
      byDate.set(row.date, entry);
    }
    for (const row of expenses) {
      const entry = byDate.get(row.date) ?? { revenue: 0, cogs: 0, expenses: 0 };
      entry.expenses = Number(row.expenses);
      byDate.set(row.date, entry);
    }

    return Array.from(byDate.entries())
      .map(([date, v]) => ({
        date,
        ...v,
        grossProfit: roundKES(v.revenue - v.cogs),
        netProfit: roundKES(v.revenue - v.cogs - v.expenses),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async productPerformance(businessId: string, from?: string, to?: string, limit = 10) {
    const { start, end } = this.resolveRange(from, to);
    const rows = await this.itemRepo
      .createQueryBuilder('item')
      .innerJoin('sales', 'sale', 'sale.id = item.saleId')
      .leftJoin('products', 'product', 'product.id = item.productId')
      .leftJoin('services', 'service', 'service.id = item.serviceId')
      .select('COALESCE(product.name, service.name, item.item_name)', 'name')
      .addSelect('SUM(item.quantity)', 'quantity')
      .addSelect('SUM(item.total)', 'revenue')
      .addSelect('COALESCE(SUM(item.cost_price * item.quantity), 0)', 'cogs')
      .where('sale.businessId = :businessId', { businessId })
      .andWhere("sale.payment_status != 'CANCELLED'")
      .andWhere("sale.sale_type != 'ADVANCE'")
      .andWhere('sale.created_at >= :start', { start })
      .andWhere('sale.created_at < :end', { end })
      .groupBy('COALESCE(product.name, service.name, item.item_name)')
      .orderBy('SUM(item.total)', 'DESC')
      .take(limit)
      .getRawMany<{ name: string; quantity: string; revenue: string; cogs: string }>();

    return rows.map((row) => ({
      name: row.name,
      quantity: Number(row.quantity),
      revenue: Number(row.revenue),
      cogs: Number(row.cogs),
      profit: roundKES(Number(row.revenue) - Number(row.cogs)),
    }));
  }

  async customerPerformance(businessId: string, limit = 10) {
    return this.customerRepo.find({
      where: { businessId },
      order: { total_spent: 'DESC' },
      take: limit,
    });
  }

  async expenseSummary(businessId: string, from?: string, to?: string) {
    const { start, end } = this.resolveRange(from, to);
    const rows = await this.expenseRepo
      .createQueryBuilder('expense')
      .leftJoin('categories', 'category', 'category.id = expense.categoryId')
      .leftJoin('categories', 'parentCategory', 'parentCategory.id = category.parentId')
      .select("COALESCE(CASE WHEN parentCategory.name IS NULL THEN category.name ELSE parentCategory.name || ' / ' || category.name END, 'Uncategorized')", 'category')
      .addSelect('COALESCE(SUM(expense.amount), 0)', 'amount')
      .where('expense.businessId = :businessId', { businessId })
      .andWhere("expense.status = 'APPROVED'")
      .andWhere('expense.expense_date >= :start', { start })
      .andWhere('expense.expense_date < :end', { end })
      .groupBy("COALESCE(CASE WHEN parentCategory.name IS NULL THEN category.name ELSE parentCategory.name || ' / ' || category.name END, 'Uncategorized')")
      .orderBy('SUM(expense.amount)', 'DESC')
      .getRawMany<{ category: string; amount: string }>();
    return rows.map((row) => ({ category: row.category, amount: Number(row.amount) }));
  }

  /** Individual expenses in range (APPROVED unless a status is given). */
  async expenseDetails(
    businessId: string,
    from?: string,
    to?: string,
    status: string = 'APPROVED',
  ) {
    const { start, end } = this.resolveRange(from, to);
    const rows = await this.expenseRepo
      .createQueryBuilder('expense')
      .leftJoin('categories', 'category', 'category.id = expense.categoryId')
      .leftJoin('categories', 'parentCategory', 'parentCategory.id = category.parentId')
      .addSelect("CASE WHEN parentCategory.name IS NULL THEN category.name ELSE parentCategory.name || ' / ' || category.name END", 'category_name')
      .where('expense.businessId = :businessId', { businessId })
      .andWhere('expense.status = :status', { status })
      .andWhere('expense.expense_date >= :start', { start })
      .andWhere('expense.expense_date < :end', { end })
      .orderBy('expense.expense_date', 'ASC')
      .getRawAndEntities();
    return rows.entities.map((expense, idx) => ({
      date: expense.expense_date,
      description: expense.description,
      category:
        (rows.raw[idx] as { category_name?: string }).category_name ??
        'Uncategorized',
      paymentMethod: expense.payment_method,
      status: expense.status,
      amount: expense.amount,
      vendor: expense.vendor,
      reference: expense.reference,
      taxAmount: expense.tax_amount,
      notes: expense.notes,
    }));
  }

  async createAccountingJournal(
    businessId: string,
    userId: string,
    dto: CreateAccountingJournalDto,
  ) {
    let debitTotal = 0;
    let creditTotal = 0;
    const seenAccounts = new Map<string, { name: string; type: string }>();
    for (const line of dto.lines) {
      const debit = Number(line.debit);
      const credit = Number(line.credit);
      if ((debit > 0) === (credit > 0)) {
        throw new BadRequestException('Each journal line must have either a debit or a credit amount.');
      }
      if (!/^\d{4,8}$/.test(line.accountCode)) {
        throw new BadRequestException('Account codes must contain 4 to 8 digits.');
      }
      const prefix = line.accountCode[0];
      const correctPrefix = line.accountType === 'ASSET' ? prefix === '1'
        : line.accountType === 'LIABILITY' ? prefix === '2'
          : line.accountType === 'EQUITY' ? prefix === '3'
            : line.accountType === 'REVENUE' ? prefix === '4'
              : ['5', '6', '7', '8'].includes(prefix);
      if (!correctPrefix) {
        throw new BadRequestException('Choose an account code that matches the account type.');
      }
      const normalizedName = line.accountName.trim();
      const existingLine = seenAccounts.get(line.accountCode);
      if (existingLine && (existingLine.name !== normalizedName || existingLine.type !== line.accountType)) {
        throw new BadRequestException('An account code cannot refer to two different accounts in one journal entry.');
      }
      seenAccounts.set(line.accountCode, { name: normalizedName, type: line.accountType });
      debitTotal += debit;
      creditTotal += credit;
    }
    if (debitTotal <= 0 || debitTotal !== creditTotal) {
      throw new BadRequestException('Total debits must equal total credits, and the entry cannot be zero.');
    }

    const transactionDate = new Date(dto.transactionDate);
    if (Number.isNaN(transactionDate.getTime())) {
      throw new BadRequestException('Enter a valid journal date.');
    }
    const from = transactionDate.toISOString().slice(0, 10);
    const next = new Date(`${from}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const chart = await this.accounting(businessId, from, next.toISOString().slice(0, 10));
    const knownAccounts = new Map(chart.chartOfAccounts.map((account) => [account.code, account]));
    for (const [code, entered] of seenAccounts) {
      const known = knownAccounts.get(code);
      if (!known && entered.type === 'EXPENSE' && code.startsWith('6')) {
        throw new BadRequestException('Expense codes from 6000 to 6999 are reserved for your expense categories. Use a 7000-series code for another expense account.');
      }
      if (known && (known.name !== entered.name || known.type !== entered.type)) {
        throw new BadRequestException(`Account ${code} already exists in the chart of accounts with a different name or type.`);
      }
    }

    const lines = dto.lines.map((line): AccountingJournalLine => ({
      accountCode: line.accountCode,
      accountName: line.accountName.trim(),
      accountType: line.accountType,
      debit: Number(line.debit),
      credit: Number(line.credit),
    }));
    const entry = this.journalRepo.create({
      businessId,
      transactionDate,
      reference: dto.reference?.trim() || null,
      description: dto.description.trim(),
      lines,
      createdById: userId,
    });
    await this.journalRepo.save(entry);
    await this.auditService.log({
      businessId,
      userId,
      action: 'ACCOUNTING_JOURNAL_POSTED',
      entity: 'accounting_journal_entry',
      entityId: entry.id,
      metadata: { reference: entry.reference, description: entry.description, lineCount: lines.length, debitTotal },
    });
    return entry;
  }

  /**
   * Management ledger assembled from recorded sales, successful receipts, approved expenses, and posted journals.
   * Opening balances and transactions outside this app are intentionally not guessed.
   */
  async accounting(businessId: string, from?: string, to?: string) {
    const { start, end } = this.resolveRange(from, to);
    await this.categoriesService.list(businessId, 'EXPENSE');
    const [sales, payments, expenses, categories, journals, saleCosts] = await Promise.all([
      this.saleRepo.createQueryBuilder('sale')
        .where('sale.businessId = :businessId', { businessId })
        .andWhere("sale.payment_status != 'CANCELLED'")
        .andWhere('sale.created_at < :end', { end })
        .orderBy('sale.created_at', 'ASC')
        .getMany(),
      this.paymentRepo.find({
        where: { businessId, status: 'SUCCESS', transaction_date: LessThan(end) },
        order: { transaction_date: 'ASC' },
      }),
      this.expenseRepo.find({
        where: { businessId, status: 'APPROVED', expense_date: LessThan(end) },
        order: { expense_date: 'ASC' },
      }),
      this.categoryRepo.find({ where: { businessId, type: 'EXPENSE' }, order: { name: 'ASC' } }),
      this.journalRepo.find({ where: { businessId, transactionDate: LessThan(end) }, order: { transactionDate: 'ASC' } }),
      this.itemRepo.createQueryBuilder('item')
        .innerJoin('sales', 'sale', 'sale.id = item.saleId')
        .select('item.saleId', 'saleId')
        .addSelect('COALESCE(SUM(COALESCE(item.cost_price, 0) * item.quantity), 0)', 'cost')
        .where('sale.businessId = :businessId', { businessId })
        .andWhere("sale.payment_status != 'CANCELLED'")
        .andWhere("sale.sale_type != 'ADVANCE'")
        .andWhere('sale.created_at < :end', { end })
        .groupBy('item.saleId')
        .getRawMany<{ saleId: string; cost: string }>(),
    ]);

    const categoryById = new Map(categories.map((category) => [category.id, category]));
    const expenseCategories = categories.sort((a, b) => {
      const aParent = categoryById.get(a.parentId ?? '')?.name ?? '';
      const bParent = categoryById.get(b.parentId ?? '')?.name ?? '';
      return `${aParent}/${a.name}`.localeCompare(`${bParent}/${b.name}`);
    });
    const accountNames = new Map<string, { code: string; name: string; type: string }>();
    const addAccount = (code: string, name: string, type: string) => accountNames.set(code, { code, name, type });
    addAccount('1000', 'Cash on hand', 'ASSET');
    addAccount('1010', 'M-Pesa wallet', 'ASSET');
    addAccount('1020', 'Bank account', 'ASSET');
    addAccount('1030', 'Card clearing', 'ASSET');
    addAccount('1100', 'Trade receivables', 'ASSET');
    addAccount('1200', 'Inventory', 'ASSET');
    addAccount('1500', 'Property and equipment', 'ASSET');
    addAccount('2000', 'Accounts payable', 'LIABILITY');
    addAccount('2200', 'Customer advances', 'LIABILITY');
    addAccount('2300', 'Loans payable', 'LIABILITY');
    addAccount('2400', 'Tax payable', 'LIABILITY');
    addAccount('3000', 'Owner capital', 'EQUITY');
    addAccount('3100', 'Retained earnings', 'EQUITY');
    addAccount('4000', 'Product sales', 'REVENUE');
    addAccount('4100', 'Service and other sales', 'REVENUE');
    addAccount('5000', 'Cost of goods sold', 'EXPENSE');
    addAccount('5100', 'Other operating expenses', 'EXPENSE');
    const inventoryCategoryIds = new Set(categories.filter((category) => {
      const parent = category.parentId ? categoryById.get(category.parentId) : null;
      return parent?.name === 'Cost of sales' && INVENTORY_EXPENSE_CATEGORIES.includes(category.name);
    }).map((category) => category.id));
    const expenseCode = new Map<string, string>();
    expenseCategories.forEach((category) => {
      const code = category.accountCode ?? '5100';
      const parentName = categoryById.get(category.parentId!)?.name;
      if (inventoryCategoryIds.has(category.id)) {
        expenseCode.set(category.id, '1200');
      } else {
        addAccount(code, parentName ? `${parentName} / ${category.name}` : `${category.name} / other`, 'EXPENSE');
        expenseCode.set(category.id, code);
      }
    });
    for (const journal of journals) {
      for (const line of journal.lines) {
        if (!accountNames.has(line.accountCode)) addAccount(line.accountCode, line.accountName, line.accountType);
      }
    }

    const methodAccount: Record<string, string> = {
      CASH: '1000',
      'M-PESA': '1010',
      MPESA: '1010',
      BANK: '1020',
      CARD: '1030',
    };
    const saleById = new Map(sales.map((sale) => [sale.id, sale]));
    const costBySale = new Map(saleCosts.map((row) => [row.saleId, Number(row.cost)]));
    const ledger: Array<{
      id: string;
      date: Date;
      reference: string;
      description: string;
      accountCode: string;
      accountName: string;
      debit: number;
      credit: number;
      counterpart: string;
      source: 'SALE' | 'PAYMENT' | 'EXPENSE' | 'JOURNAL';
      entryId: string;
    }> = [];
    const post = (args: {
      id: string;
      date: Date;
      reference: string;
      description: string;
      debitAccount: string;
      creditAccount: string;
      amount: number;
      source: 'SALE' | 'PAYMENT' | 'EXPENSE';
      reportRangeOnly?: boolean;
    }) => {
      const { amount } = args;
      if (amount <= 0) return;
      const dateMs = args.date.getTime();
      if (dateMs >= end.getTime()) return;
      const includeInLedger = dateMs >= start.getTime() && dateMs < end.getTime();
      const accounts = [args.debitAccount, args.creditAccount];
      accounts.forEach((code) => {
        if (!accountNames.has(code)) addAccount(code, `Expense account ${code}`, 'EXPENSE');
      });
      for (const [accountCode, debit, credit, counterpart] of [
        [args.debitAccount, amount, 0, args.creditAccount],
        [args.creditAccount, 0, amount, args.debitAccount],
      ] as const) {
        if (includeInLedger) ledger.push({
          id: `${args.id}:${accountCode}`,
          date: args.date,
          reference: args.reference,
          description: args.description,
          accountCode,
          accountName: accountNames.get(accountCode)!.name,
          debit,
          credit,
          counterpart: accountNames.get(counterpart)!.name,
          source: args.source,
          entryId: args.id,
        });
      }
    };

    for (const sale of sales) {
      if (sale.sale_type === 'ADVANCE') continue;
      post({
        id: `sale-${sale.id}`,
        date: sale.created_at,
        reference: sale.number ? `INV-${String(sale.number).padStart(6, '0')}` : sale.id.slice(0, 8).toUpperCase(),
        description: 'Sale recorded',
        debitAccount: '1100',
        creditAccount: sale.sale_type === 'SERVICE' ? '4100' : '4000',
        amount: sale.total,
        source: 'SALE',
      });
      const cost = costBySale.get(sale.id) ?? 0;
      if (cost > 0) {
        post({
          id: `cogs-${sale.id}`,
          date: sale.created_at,
          reference: sale.number ? `INV-${String(sale.number).padStart(6, '0')}` : sale.id.slice(0, 8).toUpperCase(),
          description: 'Cost of items sold',
          debitAccount: '5000',
          creditAccount: '1200',
          amount: cost,
          source: 'SALE',
        });
      }
      if (sale.advance_credit > 0) {
        post({
          id: `advance-applied-${sale.id}`,
          date: sale.created_at,
          reference: sale.number ? `INV-${String(sale.number).padStart(6, '0')}` : sale.id.slice(0, 8).toUpperCase(),
          description: 'Customer advance applied to sale',
          debitAccount: '2200',
          creditAccount: '1100',
          amount: sale.advance_credit,
          source: 'SALE',
        });
      }
    }
    for (const payment of payments) {
      const linkedSale = payment.saleId ? saleById.get(payment.saleId) : undefined;
      const isAdvance = linkedSale?.sale_type === 'ADVANCE' || !payment.saleId;
      post({
        id: `payment-${payment.id}`,
        date: payment.transaction_date,
        reference: payment.receipt_number ? `RCT-${String(payment.receipt_number).padStart(6, '0')}` : payment.reference ?? payment.id.slice(0, 8).toUpperCase(),
        description: linkedSale ? 'Customer payment received' : 'Customer advance received',
        debitAccount: methodAccount[payment.method] ?? '1020',
        creditAccount: isAdvance ? '2200' : '1100',
        amount: payment.amount,
        source: 'PAYMENT',
      });
    }
    for (const expense of expenses) {
      const code = expense.categoryId ? expenseCode.get(expense.categoryId) : undefined;
      post({
        id: `expense-${expense.id}`,
        date: expense.expense_date,
        reference: expense.reference || expense.id.slice(0, 8).toUpperCase(),
        description: expense.description,
        debitAccount: code ?? '5100',
        creditAccount: expense.payment_method === 'CREDIT' ? '2000' : methodAccount[expense.payment_method] ?? '1000',
        amount: expense.amount,
        source: 'EXPENSE',
      });
    }
    for (const journal of journals) {
      const reference = journal.reference || `JRN-${journal.id.slice(0, 8).toUpperCase()}`;
      const otherAccounts = journal.lines.map((line) => `${line.accountCode} ${line.accountName}`).join(', ');
      journal.lines.forEach((line, index) => {
        if (journal.transactionDate.getTime() < start.getTime() || journal.transactionDate.getTime() >= end.getTime()) return;
        ledger.push({
          id: `journal-${journal.id}-${index}`,
          entryId: `journal-${journal.id}`,
          date: journal.transactionDate,
          reference,
          description: journal.description,
          accountCode: line.accountCode,
          accountName: line.accountName,
          debit: line.debit,
          credit: line.credit,
          counterpart: otherAccounts,
          source: 'JOURNAL',
        });
      });
    }
    ledger.sort((a, b) => a.date.getTime() - b.date.getTime() || a.reference.localeCompare(b.reference));

    const accountTotals = new Map<string, { debit: number; credit: number }>();
    const openingAccountTotals = new Map<string, { debit: number; credit: number }>();
    const allDates = [
      ...sales.filter((sale) => sale.sale_type !== 'ADVANCE').flatMap((sale) => [
        { date: sale.created_at, debitAccount: '1100', creditAccount: sale.sale_type === 'SERVICE' ? '4100' : '4000', amount: sale.total },
        ...((costBySale.get(sale.id) ?? 0) > 0 ? [{ date: sale.created_at, debitAccount: '5000', creditAccount: '1200', amount: costBySale.get(sale.id)! }] : []),
        ...(sale.advance_credit > 0 ? [{ date: sale.created_at, debitAccount: '2200', creditAccount: '1100', amount: sale.advance_credit }] : []),
      ]),
      ...payments.map((payment) => {
        const sale = payment.saleId ? saleById.get(payment.saleId) : undefined;
        return { date: payment.transaction_date, debitAccount: methodAccount[payment.method] ?? '1020', creditAccount: sale?.sale_type === 'ADVANCE' || !payment.saleId ? '2200' : '1100', amount: payment.amount };
      }),
      ...expenses.map((expense) => ({
        date: expense.expense_date,
        debitAccount: expense.categoryId ? expenseCode.get(expense.categoryId) ?? '5100' : '5100',
        creditAccount: expense.payment_method === 'CREDIT' ? '2000' : methodAccount[expense.payment_method] ?? '1000',
        amount: expense.amount,
      })),
    ];
    for (const transaction of allDates) {
      if (transaction.date.getTime() >= end.getTime() || transaction.amount <= 0) continue;
      for (const [code, debit, credit] of [[transaction.debitAccount, transaction.amount, 0], [transaction.creditAccount, 0, transaction.amount]] as const) {
        const total = accountTotals.get(code) ?? { debit: 0, credit: 0 };
        total.debit += debit;
        total.credit += credit;
        accountTotals.set(code, total);
        if (transaction.date.getTime() < start.getTime()) {
          const opening = openingAccountTotals.get(code) ?? { debit: 0, credit: 0 };
          opening.debit += debit;
          opening.credit += credit;
          openingAccountTotals.set(code, opening);
        }
      }
    }
    for (const journal of journals) {
      if (journal.transactionDate.getTime() >= end.getTime()) continue;
      for (const line of journal.lines) {
        const total = accountTotals.get(line.accountCode) ?? { debit: 0, credit: 0 };
        total.debit += line.debit;
        total.credit += line.credit;
        accountTotals.set(line.accountCode, total);
        if (journal.transactionDate.getTime() < start.getTime()) {
          const opening = openingAccountTotals.get(line.accountCode) ?? { debit: 0, credit: 0 };
          opening.debit += line.debit;
          opening.credit += line.credit;
          openingAccountTotals.set(line.accountCode, opening);
        }
      }
    }

    const trialBalance = Array.from(accountTotals.entries()).map(([code, total]) => {
      const net = total.debit - total.credit;
      const account = accountNames.get(code) ?? { code, name: `Expense account ${code}`, type: 'EXPENSE' };
      return {
        accountCode: code,
        accountName: account.name,
        accountType: account.type,
        debit: Math.max(0, net),
        credit: Math.max(0, -net),
      };
    }).filter((row) => row.debit || row.credit).sort((a, b) => a.accountCode.localeCompare(b.accountCode));
    const accountBalance = (code: string) => {
      const total = accountTotals.get(code) ?? { debit: 0, credit: 0 };
      return total.debit - total.credit;
    };
    const assets = Array.from(accountTotals.keys())
      .filter((code) => accountNames.get(code)?.type === 'ASSET')
      .reduce((sum, code) => sum + accountBalance(code), 0);
    const liabilities = Array.from(accountTotals.keys())
      .filter((code) => accountNames.get(code)?.type === 'LIABILITY')
      .reduce((sum, code) => sum - accountBalance(code), 0);
    const openingBalance = (code: string) => {
      const total = openingAccountTotals.get(code) ?? { debit: 0, credit: 0 };
      return total.debit - total.credit;
    };
    const openingAssets = Array.from(openingAccountTotals.keys())
      .filter((code) => accountNames.get(code)?.type === 'ASSET')
      .reduce((sum, code) => sum + openingBalance(code), 0);
    const openingLiabilities = Array.from(openingAccountTotals.keys())
      .filter((code) => accountNames.get(code)?.type === 'LIABILITY')
      .reduce((sum, code) => sum - openingBalance(code), 0);
    const cashCodes = ['1000', '1010', '1020', '1030'];
    const otherAssets = Array.from(accountTotals.keys())
      .filter((code) => accountNames.get(code)?.type === 'ASSET' && !cashCodes.includes(code) && code !== '1100')
      .map((code) => ({ name: accountNames.get(code)!.name, amount: accountBalance(code) }))
      .filter((line) => line.amount !== 0);
    const explicitEquity = Array.from(accountTotals.keys())
      .filter((code) => accountNames.get(code)?.type === 'EQUITY')
      .map((code) => ({ name: accountNames.get(code)!.name, amount: -accountBalance(code) }))
      .filter((line) => line.amount !== 0);
    const totalEquity = assets - liabilities;
    const explicitEquityTotal = explicitEquity.reduce((sum, line) => sum + line.amount, 0);
    const balanceSheet = {
      asOf: new Date(end.getTime() - 1),
      assets: [
        { name: 'Cash and payment balances', amount: cashCodes.reduce((sum, code) => sum + accountBalance(code), 0) },
        { name: 'Trade receivables', amount: accountBalance('1100') },
        ...otherAssets,
      ].filter((line) => line.amount !== 0),
      liabilities: Array.from(accountTotals.keys())
        .filter((code) => accountNames.get(code)?.type === 'LIABILITY')
        .map((code) => ({ name: accountNames.get(code)?.name ?? 'Liability', amount: -accountBalance(code) }))
        .filter((line) => line.amount !== 0),
      equity: [
        ...explicitEquity,
        { name: 'Retained earnings and other accumulated results (calculated)', amount: totalEquity - explicitEquityTotal },
      ].filter((line) => line.amount !== 0),
      totalAssets: assets,
      totalLiabilities: liabilities,
      totalEquity,
    };
    const rangeLedger = ledger.filter((row) => row.date.getTime() >= start.getTime() && row.date.getTime() < end.getTime());
    const periodRevenue = rangeLedger.filter((row) => accountNames.get(row.accountCode)?.type === 'REVENUE' && row.credit > 0).reduce((sum, row) => sum + row.credit, 0);
    const costOfGoodsSold = rangeLedger.filter((row) => row.accountCode === '5000' && row.debit > 0).reduce((sum, row) => sum + row.debit, 0);
    const periodExpenses = rangeLedger.filter((row) => row.debit > 0 && accountNames.get(row.accountCode)?.type === 'EXPENSE' && row.accountCode !== '5000').reduce((sum, row) => sum + row.debit, 0);
    const periodCollections = rangeLedger.filter((row) => row.source === 'PAYMENT' && row.debit > 0).reduce((sum, row) => sum + row.debit, 0);
    const periodOutflows = rangeLedger.filter((row) => row.source === 'EXPENSE' && row.credit > 0 && row.accountCode !== '2000').reduce((sum, row) => sum + row.credit, 0);
    let journalOperatingCash = 0;
    let journalInvestingCash = 0;
    let journalFinancingCash = 0;
    const cashCodeSet = new Set(['1000', '1010', '1020', '1030']);
    for (const journal of journals) {
      const dateMs = journal.transactionDate.getTime();
      if (dateMs < start.getTime() || dateMs >= end.getTime()) continue;
      const counterpartLines = journal.lines.filter((line) => !cashCodeSet.has(line.accountCode));
      const cashChange = journal.lines.filter((line) => cashCodeSet.has(line.accountCode)).reduce((sum, line) => sum + line.debit - line.credit, 0);
      if (counterpartLines.some((line) => line.accountType === 'EQUITY'
        || (line.accountType === 'LIABILITY' && (line.accountCode.startsWith('23') || /loan|borrow|overdraft/i.test(line.accountName))))) {
        journalFinancingCash += cashChange;
      } else if (counterpartLines.some((line) => line.accountType === 'ASSET' && line.accountCode.startsWith('15'))) {
        journalInvestingCash += cashChange;
      }
      else journalOperatingCash += cashChange;
    }
    const chartOfAccounts = Array.from(accountNames.values()).sort((a, b) => a.code.localeCompare(b.code));
    const trialTotals = trialBalance.reduce((totals, row) => ({ debit: totals.debit + row.debit, credit: totals.credit + row.credit }), { debit: 0, credit: 0 });

    return {
      from: start,
      to: end,
      basis: 'Sales and approved expenses by their recorded dates; successful customer receipts by payment date; and posted journal entries',
      notice: 'Opening balances and adjustments can be entered as journal entries. Inventory purchases in stock categories and item costs on sales are reflected in inventory and cost of goods sold; other inventory movements and transactions not recorded in Optimas are excluded. Review the books with your accountant before statutory filing.',
      chartOfAccounts,
      ledger: rangeLedger,
      trialBalance: { rows: trialBalance, totalDebit: trialTotals.debit, totalCredit: trialTotals.credit },
      balanceSheet,
      incomeStatement: {
        revenue: periodRevenue,
        costOfGoodsSold,
        grossProfit: periodRevenue - costOfGoodsSold,
        expenses: periodExpenses,
        netIncome: periodRevenue - costOfGoodsSold - periodExpenses,
      },
      equityChanges: {
        openingEquity: openingAssets - openingLiabilities,
        netIncome: periodRevenue - costOfGoodsSold - periodExpenses,
        otherMovements: assets - liabilities - (openingAssets - openingLiabilities) - (periodRevenue - costOfGoodsSold - periodExpenses),
        closingEquity: assets - liabilities,
      },
      cashFlow: {
        cashReceived: periodCollections,
        operatingExpensesPaid: periodOutflows,
        manualOperatingAdjustments: journalOperatingCash,
        netOperatingCash: periodCollections - periodOutflows + journalOperatingCash,
        investingCashFlow: journalInvestingCash,
        financingCashFlow: journalFinancingCash,
        netChangeInCash: periodCollections - periodOutflows + journalOperatingCash + journalInvestingCash + journalFinancingCash,
      },
    };
  }

  async salesCsv(businessId: string, from?: string, to?: string) {
    const { start, end } = this.resolveRange(from, to);
    const rows = await this.saleRepo
      .createQueryBuilder('sale')
      .leftJoin('customers', 'customer', 'customer.id = sale.customerId')
      .addSelect('customer.name', 'customer_name')
      .where('sale.businessId = :businessId', { businessId })
      .andWhere('sale.created_at >= :start', { start })
      .andWhere('sale.created_at < :end', { end })
      .orderBy('sale.created_at', 'ASC')
      .getRawAndEntities();

    const header = 'Date,Customer,Payment Method,Status,Subtotal,Discount,Tax,Total\n';
    const lines = rows.entities.map((sale, idx) => {
      const raw = rows.raw[idx] as { customer_name?: string };
      const date = sale.created_at.toISOString().slice(0, 10);
      const customer = (raw.customer_name ?? 'Walk-in').replace(/,/g, ' ');
      return [
        date,
        customer,
        sale.payment_method,
        sale.payment_status,
        sale.subtotal,
        sale.discount,
        sale.tax,
        sale.total,
      ].join(',');
    });
    return header + lines.join('\n');
  }

  private async sumSales(businessId: string, start: Date, end: Date): Promise<number> {
    const row = await this.saleRepo
      .createQueryBuilder('sale')
      .select('COALESCE(SUM(sale.total), 0)', 'sum')
      .where('sale.businessId = :businessId', { businessId })
      .andWhere("sale.payment_status != 'CANCELLED'")
      .andWhere("sale.sale_type != 'ADVANCE'")
      .andWhere('sale.created_at >= :start', { start })
      .andWhere('sale.created_at < :end', { end })
      .getRawOne<{ sum: string }>();
    return Number(row?.sum ?? 0);
  }

  private async sumCogs(businessId: string, start: Date, end: Date): Promise<number> {
    const row = await this.itemRepo
      .createQueryBuilder('item')
      .innerJoin('sales', 'sale', 'sale.id = item.saleId')
      .select('COALESCE(SUM(item.cost_price * item.quantity), 0)', 'sum')
      .where('sale.businessId = :businessId', { businessId })
      .andWhere("sale.payment_status != 'CANCELLED'")
      .andWhere("sale.sale_type != 'ADVANCE'")
      .andWhere('sale.created_at >= :start', { start })
      .andWhere('sale.created_at < :end', { end })
      .getRawOne<{ sum: string }>();
    return Number(row?.sum ?? 0);
  }

  private async sumExpenses(businessId: string, start: Date, end: Date): Promise<number> {
    const row = await this.expenseRepo
      .createQueryBuilder('expense')
      .leftJoin('categories', 'category', 'category.id = expense.categoryId')
      .leftJoin('categories', 'parentCategory', 'parentCategory.id = category.parentId')
      .select('COALESCE(SUM(expense.amount), 0)', 'sum')
      .where('expense.businessId = :businessId', { businessId })
      .andWhere('(parentCategory.name IS NULL OR parentCategory.name != :costOfSales OR category.name NOT IN (:...inventoryNames))', {
        costOfSales: 'Cost of sales',
        inventoryNames: INVENTORY_EXPENSE_CATEGORIES,
      })
      .andWhere("expense.status = 'APPROVED'")
      .andWhere('expense.expense_date >= :start', { start })
      .andWhere('expense.expense_date < :end', { end })
      .getRawOne<{ sum: string }>();
    return Number(row?.sum ?? 0);
  }

  private async countSales(businessId: string, start: Date, end: Date): Promise<number> {
    const row = await this.saleRepo
      .createQueryBuilder('sale')
      .select('COUNT(*)', 'count')
      .where('sale.businessId = :businessId', { businessId })
      .andWhere("sale.payment_status != 'CANCELLED'")
      .andWhere("sale.sale_type != 'ADVANCE'")
      .andWhere('sale.created_at >= :start', { start })
      .andWhere('sale.created_at < :end', { end })
      .getRawOne<{ count: string }>();
    return Number(row?.count ?? 0);
  }

  private async revenueByMethod(businessId: string, start: Date, end: Date) {
    const rows = await this.saleRepo
      .createQueryBuilder('sale')
      .select('sale.payment_method', 'method')
      .addSelect('COALESCE(SUM(sale.total), 0)', 'total')
      .where('sale.businessId = :businessId', { businessId })
      .andWhere("sale.payment_status != 'CANCELLED'")
      .andWhere("sale.sale_type != 'ADVANCE'")
      .andWhere('sale.created_at >= :start', { start })
      .andWhere('sale.created_at < :end', { end })
      .groupBy('sale.payment_method')
      .getRawMany<{ method: string; total: string }>();
    return rows.map((row) => ({ method: row.method, total: Number(row.total) }));
  }
}
