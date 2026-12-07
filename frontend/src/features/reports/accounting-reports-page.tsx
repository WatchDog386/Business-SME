import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Download, Eye, Plus, Trash2 } from 'lucide-react';
import { reportsApi } from '@/api/endpoints';
import type { AccountingAccountType, AccountingPdfReport, AccountingReportData } from '@/api/types';
import { apiErrorMessage } from '@/api/client';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { PageLoader } from '@/components/ui/spinner';
import { formatKES } from '@/lib/utils';
import { useRole } from '@/hooks/use-role';
import { useActiveBusiness } from '@/stores/business';

type ReportKind = 'balance-sheet' | 'profit-loss' | 'trial-balance' | 'general-journal' | 'general-ledger' | 'equity' | 'cash-flow' | 'accounts';
type EditableLine = { id: string; label: string; value: string };
type EditableSection = { id: string; title: string; rows: EditableLine[] };
type JournalDraftLine = { id: string; accountCode: string; accountName: string; accountType: AccountingAccountType; debit: string; credit: string };

const REPORTS: Array<{ id: ReportKind; label: string }> = [
  { id: 'balance-sheet', label: 'Balance sheet' },
  { id: 'profit-loss', label: 'Profit & loss' },
  { id: 'trial-balance', label: 'Trial balance' },
  { id: 'general-journal', label: 'General journal' },
  { id: 'general-ledger', label: 'General ledger' },
  { id: 'equity', label: 'Changes in equity' },
  { id: 'cash-flow', label: 'Cash flow' },
  { id: 'accounts', label: 'Chart of accounts' },
];

function todayInZone(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

function dateRangeLabel(from: string, through: string): string {
  return `${from} to ${through}`;
}

function fmt(value: number): string {
  return formatKES(value);
}

function wrapText(value: string, maxLength = 76): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of value.split(/\s+/)) {
    if (line && `${line} ${word}`.length > maxLength) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function shorten(value: string, maxLength = 175): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function makeSections(kind: ReportKind, data: AccountingReportData, accountFilter: string): EditableSection[] {
  const section = (title: string, rows: Array<{ label: string; value: string }>): EditableSection => ({
    id: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    title,
    rows: rows.map((row, index) => ({ id: `${kind}-${index}-${row.label}`, ...row })),
  });
  const sumRows = (heading: string, rows: Array<{ name: string; amount: number }>) => [
    { label: heading, value: '' },
    ...rows.map((row) => ({ label: row.name, value: fmt(row.amount) })),
  ];

  if (kind === 'balance-sheet') {
    const balance = data.balanceSheet;
    return [section('Statement of financial position', [
      ...sumRows('Assets', balance.assets),
      { label: 'Total assets', value: fmt(balance.totalAssets) },
      ...sumRows('Liabilities', balance.liabilities),
      { label: 'Total liabilities', value: fmt(balance.totalLiabilities) },
      ...sumRows('Equity', balance.equity),
      { label: 'Total equity', value: fmt(balance.totalEquity) },
      { label: 'Total liabilities and equity', value: fmt(balance.totalLiabilities + balance.totalEquity) },
    ])];
  }
  if (kind === 'profit-loss') {
    return [section('Statement of profit or loss', [
      { label: 'Revenue', value: fmt(data.incomeStatement.revenue) },
      { label: 'Cost of goods sold', value: fmt(data.incomeStatement.costOfGoodsSold) },
      { label: 'Gross profit', value: fmt(data.incomeStatement.grossProfit) },
      { label: 'Operating expenses', value: fmt(data.incomeStatement.expenses) },
      { label: 'Net income', value: fmt(data.incomeStatement.netIncome) },
    ])];
  }
  if (kind === 'trial-balance') {
    return [section('Trial balance', [
      { label: 'Account', value: 'Debit / Credit' },
      ...data.trialBalance.rows.map((row) => ({
        label: `${row.accountCode} · ${row.accountName}`,
        value: `${row.debit ? `Dr ${fmt(row.debit)}` : '—'}  /  ${row.credit ? `Cr ${fmt(row.credit)}` : '—'}`,
      })),
      { label: 'Total', value: `${fmt(data.trialBalance.totalDebit)}  /  ${fmt(data.trialBalance.totalCredit)}` },
    ])];
  }
  if (kind === 'general-ledger') {
    const matchingRows = data.ledger.filter((row) => !accountFilter || row.accountCode === accountFilter);
    const rows = matchingRows.slice(0, 200);
    return [section('General ledger', [
      { label: 'Date · reference · account · details', value: 'Debit / Credit' },
      ...rows.map((row) => ({
        label: shorten(`${new Date(row.date).toLocaleDateString('en-KE')} · ${row.reference} · ${row.accountCode} ${row.accountName} · ${row.description}`),
        value: `${row.debit ? `Dr ${fmt(row.debit)}` : '—'}  /  ${row.credit ? `Cr ${fmt(row.credit)}` : '—'}`,
      })),
      ...(matchingRows.length > rows.length ? [{ label: 'Further entries', value: `${matchingRows.length - rows.length} more; filter by account to include them.` }] : []),
    ])];
  }
  if (kind === 'general-journal') {
    return [section('General journal', [
      { label: 'Date · reference · account · details', value: 'Posting' },
      ...data.ledger.slice(0, 200).map((row) => ({
        label: shorten(`${new Date(row.date).toLocaleDateString('en-KE')} · ${row.reference} · ${row.accountCode} ${row.accountName} · ${row.description}`),
        value: row.debit ? `Dr ${fmt(row.debit)}` : `Cr ${fmt(row.credit)}`,
      })),
      ...(data.ledger.length > 200 ? [{ label: 'Further entries', value: `${data.ledger.length - 200} more; narrow the date range to include them.` }] : []),
    ])];
  }
  if (kind === 'equity') {
    const changes = data.equityChanges;
    return [section('Statement of changes in equity', [
      { label: 'Opening equity (calculated)', value: fmt(changes.openingEquity) },
      { label: 'Net income for the period', value: fmt(changes.netIncome) },
      { label: 'Other owner movements and basis adjustments (calculated)', value: fmt(changes.otherMovements) },
      { label: 'Closing equity (calculated)', value: fmt(changes.closingEquity) },
    ])];
  }
  if (kind === 'cash-flow') {
    return [section('Statement of cash flows', [
      { label: 'Customer payments received', value: fmt(data.cashFlow.cashReceived) },
      { label: 'Operating expenses paid', value: fmt(data.cashFlow.operatingExpensesPaid) },
      { label: 'Other manual operating adjustments', value: fmt(data.cashFlow.manualOperatingAdjustments) },
      { label: 'Net operating cash flow', value: fmt(data.cashFlow.netOperatingCash) },
      { label: 'Investing cash flow', value: fmt(data.cashFlow.investingCashFlow) },
      { label: 'Financing cash flow', value: fmt(data.cashFlow.financingCashFlow) },
      { label: 'Net change in cash', value: fmt(data.cashFlow.netChangeInCash) },
    ])];
  }
  return [section('Chart of accounts', data.chartOfAccounts.map((account) => ({
    label: `${account.code} · ${account.name}`,
    value: account.type,
  })))];
}

export function AccountingReportsPage() {
  const queryClient = useQueryClient();
  const business = useActiveBusiness();
  const { canApprove } = useRole();
  const timezone = business?.timezone ?? 'Africa/Nairobi';
  const today = todayInZone(timezone);
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [through, setThrough] = useState(today);
  const [kind, setKind] = useState<ReportKind>('balance-sheet');
  const [accountFilter, setAccountFilter] = useState('');
  const [title, setTitle] = useState('Balance sheet');
  const [sections, setSections] = useState<EditableSection[]>([]);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [journalOpen, setJournalOpen] = useState(false);
  const [journalDate, setJournalDate] = useState(today);
  const [journalReference, setJournalReference] = useState('');
  const [journalDescription, setJournalDescription] = useState('Opening balance or adjustment');
  const [journalLines, setJournalLines] = useState<JournalDraftLine[]>([]);
  const [journalError, setJournalError] = useState<string | null>(null);
  const params = useMemo(() => ({ from, to: nextDay(through) }), [from, through]);
  const query = useQuery({
    queryKey: ['reports', 'accounting', params.from, params.to],
    queryFn: () => reportsApi.accounting(params),
    enabled: canApprove && from <= through,
  });
  const data = query.data;
  const journalMutation = useMutation({
    mutationFn: reportsApi.createAccountingJournal,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['reports', 'accounting'] });
      setJournalOpen(false);
      setJournalLines([]);
      setJournalReference('');
      setJournalDescription('Opening balance or adjustment');
      setJournalError(null);
    },
    onError: (err) => setJournalError(apiErrorMessage(err)),
  });
  const journalDebit = journalLines.reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
  const journalCredit = journalLines.reduce((sum, line) => sum + (Number(line.credit) || 0), 0);
  const journalBalanced = journalLines.length >= 2
    && journalDebit > 0
    && journalDebit === journalCredit
    && journalLines.every((line) => Boolean(line.accountCode)
      && ((Number(line.debit) > 0) !== (Number(line.credit) > 0))
      && Number.isInteger(Number(line.debit) || 0)
      && Number.isInteger(Number(line.credit) || 0));

  const openJournal = () => {
    const chart = data?.chartOfAccounts ?? [];
    const cash = chart.find((account) => account.code === '1000') ?? chart[0];
    const capital = chart.find((account) => account.code === '3000') ?? chart[0];
    setJournalDate(through);
    setJournalReference('');
    setJournalDescription('Opening balance or adjustment');
    setJournalLines([
      { id: 'journal-line-1', accountCode: cash?.code ?? '', accountName: cash?.name ?? '', accountType: (cash?.type ?? 'ASSET') as AccountingAccountType, debit: '', credit: '' },
      { id: 'journal-line-2', accountCode: capital?.code ?? '', accountName: capital?.name ?? '', accountType: (capital?.type ?? 'EQUITY') as AccountingAccountType, debit: '', credit: '' },
    ]);
    setJournalError(null);
    setJournalOpen(true);
  };

  const changeJournalLine = (id: string, change: Partial<JournalDraftLine>) => {
    setJournalLines((lines) => lines.map((line) => line.id === id ? { ...line, ...change } : line));
  };

  useEffect(() => {
    if (!data) return;
    const next = makeSections(kind, data, accountFilter);
    setSections(next);
    setTitle(REPORTS.find((report) => report.id === kind)?.label ?? 'Accounting report');
    setPdfUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return null;
    });
  }, [data, kind, accountFilter]);

  useEffect(() => () => {
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  }, [pdfUrl]);

  const clearPreview = () => {
    setPdfUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return null;
    });
  };

  const updateLine = (sectionId: string, lineId: string, change: Partial<EditableLine>) => {
    clearPreview();
    setSections((current) => current.map((section) => section.id === sectionId
      ? { ...section, rows: section.rows.map((line) => line.id === lineId ? { ...line, ...change } : line) }
      : section));
  };

  const moveLine = (sectionId: string, lineId: string, direction: -1 | 1) => {
    clearPreview();
    setSections((current) => current.map((section) => {
      if (section.id !== sectionId) return section;
      const index = section.rows.findIndex((row) => row.id === lineId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= section.rows.length) return section;
      const rows = [...section.rows];
      [rows[index], rows[target]] = [rows[target], rows[index]];
      return { ...section, rows };
    }));
  };

  const addLine = (sectionId: string) => {
    clearPreview();
    setSections((current) => current.map((section) => section.id === sectionId
      ? { ...section, rows: [...section.rows, { id: `${sectionId}-${Date.now()}`, label: 'New line', value: '' }] }
      : section));
  };

  const removeLine = (sectionId: string, lineId: string) => {
    clearPreview();
    setSections((current) => current.map((section) => section.id === sectionId
      ? { ...section, rows: section.rows.filter((line) => line.id !== lineId) }
      : section));
  };

  const preparePdf = async (download: boolean) => {
    if (!data) return;
    setPdfBusy(true);
    setError(null);
    try {
      const report: AccountingPdfReport = {
        title,
        period: `${dateRangeLabel(from, through)} · ${data.basis}`,
        sections: [...sections.map((section) => ({
          title: section.title,
          rows: section.rows.map(({ label, value }) => ({ label, value })),
        })), {
          title: 'Basis and coverage',
          rows: wrapText(data.notice).map((value, index) => ({ label: index === 0 ? 'Scope note' : '', value })),
        }],
      };
      const blob = await reportsApi.accountingPdf(params, report);
      const url = URL.createObjectURL(blob);
      setPdfUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return url;
      });
      if (download) {
        const link = document.createElement('a');
        link.href = url;
        link.download = `${kind}-${through}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setPdfBusy(false);
    }
  };

  if (!canApprove) {
    return <Alert variant="error" title="Accounting reports are for business admins" inline>Ask an owner, manager or accountant to share these statements.</Alert>;
  }

  return (
    <div className="space-y-5 pb-10">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link to="/reports" className="flex h-10 items-center gap-2 rounded-full border border-edge bg-surface px-4 text-sm font-medium text-foreground-2 hover:bg-surface-2">
            <ArrowLeft className="h-4 w-4" aria-hidden /> Reports
          </Link>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">Accounting reports</h1>
            <p className="text-xs text-foreground-4">Statements, ledgers and PDF preparation</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={openJournal} disabled={!data || journalMutation.isPending}>
            <Plus className="h-4 w-4" /> Journal entry
          </Button>
          <Button variant="outline" onClick={() => void preparePdf(false)} disabled={!data || pdfBusy}>
            <Eye className="h-4 w-4" /> {pdfBusy ? 'Preparing…' : 'Preview PDF'}
          </Button>
          <Button onClick={() => void preparePdf(true)} disabled={!data || pdfBusy}>
            <Download className="h-4 w-4" /> Export PDF
          </Button>
        </div>
      </header>

      {data && <Alert variant="warning" title="Report coverage" inline>{data.notice} These management reports use {data.basis.toLowerCase()}.</Alert>}
      {(error || query.error) && <Alert variant="error" title="Report could not be prepared" inline>{error ?? apiErrorMessage(query.error)}</Alert>}

      {journalOpen && data && (
        <section className="rounded-2xl border border-[#adc8b7] bg-[#f1f6f2] p-4 [.dark_&]:bg-[#17251d]">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-foreground">Record a journal entry</h2>
              <p className="mt-1 max-w-3xl text-xs leading-5 text-foreground-4">Use this for opening balances, owner capital, loans, assets, corrections and other adjustments. Each entry posts balanced debits and credits to the books.</p>
            </div>
            <span className={`rounded-full px-3 py-1 text-xs font-semibold ${journalBalanced ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
              {journalBalanced ? 'Balanced' : 'Debits and credits must match'}
            </span>
          </div>
          <form className="space-y-4" onSubmit={(event) => {
            event.preventDefault();
            setJournalError(null);
            journalMutation.mutate({
              transactionDate: journalDate,
              reference: journalReference.trim() || undefined,
              description: journalDescription.trim(),
              lines: journalLines.map(({ accountCode, accountName, accountType, debit, credit }) => ({
                accountCode,
                accountName,
                accountType,
                debit: Number(debit) || 0,
                credit: Number(credit) || 0,
              })),
            });
          }}>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <Label htmlFor="journal-date">Entry date</Label>
                <Input id="journal-date" type="date" value={journalDate} max={today} onChange={(event) => setJournalDate(event.target.value)} required />
              </div>
              <div>
                <Label htmlFor="journal-reference">Reference</Label>
                <Input id="journal-reference" value={journalReference} onChange={(event) => setJournalReference(event.target.value)} maxLength={100} placeholder="Optional" />
              </div>
              <div>
                <Label htmlFor="journal-description">Description</Label>
                <Input id="journal-description" value={journalDescription} onChange={(event) => setJournalDescription(event.target.value)} maxLength={180} required />
              </div>
            </div>
            <div className="space-y-2">
              {journalLines.map((line) => (
                <div key={line.id} className="grid gap-2 sm:grid-cols-[minmax(220px,1fr)_minmax(110px,0.45fr)_minmax(110px,0.45fr)_auto]">
                  <Select aria-label="Journal account" value={line.accountCode} onChange={(event) => {
                    const account = data.chartOfAccounts.find((item) => item.code === event.target.value);
                    if (account) changeJournalLine(line.id, { accountCode: account.code, accountName: account.name, accountType: account.type as AccountingAccountType });
                  }}>
                    {data.chartOfAccounts.map((account) => <option key={account.code} value={account.code}>{account.code} · {account.name} ({account.type.toLowerCase()})</option>)}
                  </Select>
                  <Input aria-label="Debit amount" type="number" inputMode="numeric" min={0} step={1} value={line.debit} onChange={(event) => changeJournalLine(line.id, { debit: event.target.value })} placeholder="Debit" />
                  <Input aria-label="Credit amount" type="number" inputMode="numeric" min={0} step={1} value={line.credit} onChange={(event) => changeJournalLine(line.id, { credit: event.target.value })} placeholder="Credit" />
                  <button type="button" aria-label="Remove journal line" disabled={journalLines.length <= 2} onClick={() => setJournalLines((lines) => lines.filter((item) => item.id !== line.id))} className="flex h-10 w-10 items-center justify-center rounded-xl text-foreground-4 hover:text-danger disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium tabular-nums text-foreground-3">
                <span>Debits {fmt(journalDebit)}</span><span aria-hidden>·</span><span>Credits {fmt(journalCredit)}</span>
                <button type="button" onClick={() => {
                  const account = data.chartOfAccounts[0];
                  if (!account) return;
                  setJournalLines((lines) => [...lines, { id: `journal-line-${Date.now()}`, accountCode: account.code, accountName: account.name, accountType: account.type as AccountingAccountType, debit: '', credit: '' }]);
                }} className="ml-2 inline-flex items-center gap-1 font-semibold text-accent hover:underline"><Plus className="h-3.5 w-3.5" /> Add line</button>
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setJournalOpen(false)}>Cancel</Button>
                <Button type="submit" disabled={!journalBalanced || journalMutation.isPending} loading={journalMutation.isPending}>Post journal entry</Button>
              </div>
            </div>
            {journalError && <Alert variant="error" inline>{journalError}</Alert>}
          </form>
        </section>
      )}

      <section className="grid gap-3 rounded-2xl border border-edge bg-surface p-4 md:grid-cols-[1fr_1fr_1.5fr] md:items-end">
        <div>
          <Label htmlFor="accounting-from">From</Label>
          <Input id="accounting-from" type="date" value={from} max={through} onChange={(event) => setFrom(event.target.value)} />
        </div>
        <div>
          <Label htmlFor="accounting-through">Through</Label>
          <Input id="accounting-through" type="date" value={through} min={from} max={today} onChange={(event) => setThrough(event.target.value)} />
        </div>
        <div className="flex flex-wrap gap-2">
          {REPORTS.map((report) => (
            <button key={report.id} type="button" onClick={() => setKind(report.id)} aria-pressed={kind === report.id}
              className={`rounded-full px-3 py-2 text-xs font-semibold transition-colors ${kind === report.id ? 'bg-[#203b31] text-white' : 'bg-surface-2 text-foreground-3 hover:text-foreground'}`}>
              {report.label}
            </button>
          ))}
        </div>
      </section>

      {kind === 'general-ledger' && data && (
        <div className="max-w-sm">
          <Label htmlFor="ledger-account">Account filter</Label>
          <Select id="ledger-account" value={accountFilter} onChange={(event) => setAccountFilter(event.target.value)}>
            <option value="">All accounts</option>
            {data.chartOfAccounts.map((account) => <option key={account.code} value={account.code}>{account.code} · {account.name}</option>)}
          </Select>
        </div>
      )}

      {query.isLoading && <PageLoader />}
      {data && (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(420px,0.9fr)_minmax(0,1.1fr)]">
          <section className="overflow-hidden rounded-2xl border border-edge bg-surface">
            <div className="border-b border-edge px-5 py-4">
              <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground-4">Report editor</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <div>
                  <Label htmlFor="accounting-title">PDF title</Label>
                  <Input id="accounting-title" value={title} onChange={(event) => { clearPreview(); setTitle(event.target.value); }} maxLength={120} />
                </div>
                <span className="pb-2 text-xs text-foreground-4">{dateRangeLabel(from, through)}</span>
              </div>
            </div>
            <div className="space-y-4 p-4">
              {sections.map((section) => (
                <div key={section.id} className="rounded-xl border border-edge bg-surface-2 p-3">
                  <Label htmlFor={`section-${section.id}`}>Section heading</Label>
                  <Input id={`section-${section.id}`} value={section.title} onChange={(event) => {
                    clearPreview();
                    setSections((current) => current.map((item) => item.id === section.id ? { ...item, title: event.target.value } : item));
                  }} maxLength={100} />
                  <div className="mt-3 space-y-2">
                    {section.rows.map((line, index) => (
                      <div key={line.id} className="grid grid-cols-[minmax(0,1fr)_minmax(120px,0.65fr)_auto] gap-2">
                        <Input aria-label="Report line label" value={line.label} onChange={(event) => updateLine(section.id, line.id, { label: event.target.value })} maxLength={180} />
                        <Input aria-label="Report line value" value={line.value} onChange={(event) => updateLine(section.id, line.id, { value: event.target.value })} maxLength={80} />
                        <div className="flex items-center">
                          <button type="button" aria-label="Move row up" onClick={() => moveLine(section.id, line.id, -1)} disabled={index === 0} className="rounded p-1 text-foreground-4 hover:text-foreground disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                          <button type="button" aria-label="Move row down" onClick={() => moveLine(section.id, line.id, 1)} disabled={index === section.rows.length - 1} className="rounded p-1 text-foreground-4 hover:text-foreground disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                          <button type="button" aria-label="Remove report line" onClick={() => removeLine(section.id, line.id)} className="rounded p-1 text-foreground-4 hover:text-danger"><Trash2 className="h-4 w-4" /></button>
                        </div>
                      </div>
                    ))}
                  </div>
                  <button type="button" onClick={() => addLine(section.id)} className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline">
                    <Plus className="h-3.5 w-3.5" /> Add a report line
                  </button>
                </div>
              ))}
              <p className="text-xs text-foreground-4">Edit labels and amounts, reorder or remove rows, or add your own lines. The PDF uses the edited version shown here.</p>
            </div>
          </section>

          <section className="overflow-hidden rounded-2xl border border-edge bg-[#e8e9e6]">
            <div className="flex items-center justify-between border-b border-edge bg-surface px-5 py-4">
              <div>
                <h2 className="text-sm font-semibold text-foreground">PDF preview</h2>
                <p className="text-xs text-foreground-4">{pdfUrl ? 'Preview reflects your current edits.' : 'Prepare the PDF to review the export.'}</p>
              </div>
              {pdfUrl && <Button variant="outline" size="sm" onClick={() => void preparePdf(true)} disabled={pdfBusy}><Download className="h-4 w-4" /> Export this PDF</Button>}
            </div>
            {pdfUrl ? (
              <iframe title="Accounting report PDF preview" src={pdfUrl} className="h-[78vh] min-h-[560px] w-full bg-white" />
            ) : (
              <div className="flex min-h-[420px] flex-col items-center justify-center px-8 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white text-[#355c4a] shadow-sm"><Eye className="h-6 w-6" /></div>
                <p className="mt-4 text-sm font-semibold text-foreground">Your prepared statement will appear here</p>
                <p className="mt-1 max-w-sm text-xs leading-5 text-foreground-4">Make the changes you need in the editor, then preview the exact PDF before exporting it.</p>
                <Button className="mt-5" onClick={() => void preparePdf(false)} disabled={!data || pdfBusy}><Eye className="h-4 w-4" /> Preview PDF</Button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
