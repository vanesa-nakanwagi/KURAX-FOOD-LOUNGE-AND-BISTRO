import { useEffect, useState } from 'react';
import { CalendarDays, CircleDollarSign, Download, FileSpreadsheet, Flame, RefreshCw } from 'lucide-react';
import * as XLSX from 'xlsx';
import API_URL from '../../config/api';
import Pagination from '../components/Pagination';
import { downloadReportPdf } from '../reportExport';
import { useData } from '../../customer/components/context/DataContext';

function todayInKampala() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date());
}

function rangeForPreset(preset, baseDate = todayInKampala()) {
  const today = baseDate;
  const cursor = new Date(`${today}T12:00:00Z`);
  if (preset === 'Yesterday') {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const yesterday = cursor.toISOString().slice(0, 10);
    return [yesterday, yesterday];
  }
  if (preset === 'This Week') {
    cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7));
    return [cursor.toISOString().slice(0, 10), today];
  }
  if (preset === 'This Month') return [`${today.slice(0, 7)}-01`, today];
  return [today, today];
}

function readSession() {
  try { return JSON.parse(localStorage.getItem('kurax_user') || 'null'); }
  catch { return null; }
}

function currency(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

function reportSections(report) {
  const summary = report?.summary || {};
  return [
    {
      title: 'Summary',
      columns: ['Metric', 'Value'],
      rows: [
        ['Orders', summary.total_orders ?? 0],
        ['Total sales', currency(summary.total_sales)],
        ['Gross sales before voids', currency(summary.gross_sales)],
        ['Approved voids', `${currency(summary.voided_total)} (${summary.voided_quantity ?? 0} items)`],
        ['Collected', currency(summary.amount_collected)],
        ['Credit payments received', currency(summary.credit_payments_received)],
        ['Outstanding', currency(summary.total_outstanding)],
        ['Partially paid orders', summary.partially_paid_orders ?? 0],
        ['Partially paid amount', currency(summary.partially_paid_amount)],
        ['Fully settled orders', summary.fully_settled_orders ?? 0],
        ['Outstanding orders', summary.outstanding_orders ?? 0],
      ],
    },
    {
      title: 'Sales by Shisha waiter',
      columns: ['Waiter', 'Orders', 'Net sales', 'Voided', 'Gross sales', 'Collected', 'Outstanding'],
      rows: (report?.by_waiter || []).map(row => [row.waiter_name, row.total_orders, currency(row.total_sales), currency(row.voided_total), currency(row.gross_sales), currency(row.amount_collected), currency(row.outstanding)]),
    },
    {
      title: 'Sales by Shisha mixer and HOD',
      columns: ['Staff', 'Role', 'Orders', 'Net sales', 'Voided', 'Gross sales'],
      rows: (report?.by_mixer || []).map(row => [
        row.mixer_name,
        row.handler_role === 'SHISHA_HOD' ? 'HOD' : 'Mixer',
        row.total_orders,
        currency(row.total_sales),
        currency(row.voided_total),
        currency(row.gross_sales),
      ]),
    },
    {
      title: 'Approved voids by item',
      columns: ['Item', 'Quantity voided', 'Amount voided'],
      rows: (report?.by_voided_item || []).map(row => [row.item_name, row.quantity, currency(row.amount)]),
    },
    {
      title: 'Collected by payment method',
      columns: ['Payment method', 'Confirmed payments', 'Amount'],
      rows: (report?.by_payment_method || []).map(row => [row.payment_method, row.payment_count, currency(row.amount)]),
    },
    {
      title: 'Credit payment settlements',
      columns: ['Date', 'Order', 'Client', 'Phone', 'Waiter', 'Method', 'Amount', 'Reference'],
      rows: (report?.credit_payments || []).map(row => [
        row.confirmed_at ? new Date(row.confirmed_at).toLocaleString() : '-',
        row.reference,
        row.client_name || '-',
        row.client_phone || '-',
        row.waiter_name || '-',
        row.payment_method,
        currency(row.amount),
        row.transaction_id || '-',
      ]),
    },
    {
      title: 'Credit account status',
      columns: ['Order', 'Table', 'Item', 'Client', 'Phone', 'Waiter', 'Credit amount', 'Paid', 'Balance', 'Status'],
      rows: (report?.credit_ledger || []).map(row => [
        row.reference,
        row.table_id || '-',
        row.item_name || 'Whole table',
        row.client_name || '-',
        row.client_phone || '-',
        row.waiter_name || '-',
        currency(row.credit_amount),
        currency(row.amount_paid),
        currency(row.outstanding_balance),
        String(row.credit_status || '').replaceAll('_', ' '),
      ]),
    },
  ];
}

function DataTable({ title, columns, rows, dark }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const visibleRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const heading = dark ? 'text-white' : 'text-zinc-900';
  const muted = dark ? 'text-zinc-400' : 'text-zinc-500';
  const border = dark ? 'border-white/10' : 'border-zinc-100';
  const minimumWidth = columns.length >= 8 ? 'min-w-[900px]' : 'min-w-[520px]';
  useEffect(() => {
    setPage(1);
  }, [title]);

  return (
    <section className={`overflow-hidden rounded-lg border ${dark ? 'border-white/10 bg-zinc-900' : 'border-zinc-200 bg-white'}`}>
      <h2 className={`border-b px-4 py-3 text-sm font-black ${heading} ${border}`}>{title}</h2>
      <div className="overflow-x-auto">
        <table className={`w-full ${minimumWidth} text-left text-sm`}>
          <thead className={dark ? 'bg-white/5 text-zinc-400' : 'bg-zinc-50 text-zinc-500'}>
            <tr>{columns.map(column => <th key={column} className="px-4 py-2.5 text-[10px] font-black uppercase tracking-wide">{column}</th>)}</tr>
          </thead>
          <tbody>
            {rows.length ? visibleRows.map((row, index) => (
              <tr key={`${row[0]}-${index}`} className={`border-t ${border}`}>
                {row.map((value, cellIndex) => <td key={`${cellIndex}`} className={`px-4 py-3 ${cellIndex === 0 ? `font-semibold ${heading}` : muted}`}>{value}</td>)}
              </tr>
            )) : <tr><td colSpan={columns.length} className={`px-4 py-7 text-center ${muted}`}>No records for this period.</td></tr>}
          </tbody>
        </table>
      </div>
      {rows.length > 0 && (
        <div className="px-4">
          <Pagination
            page={currentPage}
            pageSize={pageSize}
            totalRecords={rows.length}
            onPageChange={setPage}
            onPageSizeChange={size => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </div>
      )}
    </section>
  );
}

function CreditLedgerPage({ report, dark }) {
  const [selectedStatus, setSelectedStatus] = useState('OUTSTANDING');
  const rows = report?.credit_ledger || [];
  const statusOptions = [
    { key: 'OUTSTANDING', label: 'Outstanding', matches: row => Number(row.outstanding_balance || 0) > 0, value: row => Number(row.outstanding_balance || 0), valueLabel: 'Balance due' },
    { key: 'FULLY_SETTLED', label: 'Fully settled', matches: row => row.credit_status === 'FULLY_SETTLED', value: row => Number(row.credit_amount || 0), valueLabel: 'Settled amount' },
    { key: 'PARTIALLY_PAID', label: 'Partially paid', matches: row => row.credit_status === 'PARTIALLY_PAID', value: row => Number(row.amount_paid || 0), valueLabel: 'Paid so far' },
  ];
  const selectedOption = statusOptions.find(option => option.key === selectedStatus) || statusOptions[0];
  const visibleRows = rows
    .filter(selectedOption.matches)
    .map(row => [
      row.reference,
      row.table_id || '-',
      row.item_name || 'Whole table',
      row.client_name || '-',
      row.client_phone || '-',
      row.waiter_name || '-',
      currency(row.credit_amount),
      currency(row.amount_paid),
      currency(row.outstanding_balance),
    ]);

  return (
    <section className="space-y-5">
      <div>
        <h2 className={`text-lg font-black ${dark ? 'text-white' : 'text-zinc-900'}`}>Credit accounts</h2>
        <p className={`mt-1 text-sm ${dark ? 'text-zinc-400' : 'text-zinc-500'}`}>
          Outstanding includes partially paid credits that still have a balance; fully settled credits are listed separately.
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {statusOptions.map(option => {
          const matchingRows = rows.filter(option.matches);
          const total = matchingRows.reduce((sum, row) => sum + option.value(row), 0);
          const isSelected = selectedStatus === option.key;
          return (
            <button
              key={option.key}
              type="button"
              onClick={() => setSelectedStatus(option.key)}
              aria-pressed={isSelected}
              className={`rounded-xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 ${
                isSelected
                  ? 'border-purple-500 bg-purple-50 shadow-sm'
                  : dark ? 'border-white/10 bg-zinc-900 hover:border-purple-400' : 'border-zinc-200 bg-white hover:border-purple-300'
              }`}
            >
              <span className={`text-xs font-black uppercase tracking-wide ${dark && !isSelected ? 'text-zinc-400' : 'text-zinc-500'}`}>{option.label}</span>
              <span className={`mt-2 block text-2xl font-black ${isSelected ? 'text-purple-800' : dark ? 'text-white' : 'text-zinc-900'}`}>{matchingRows.length}</span>
              <span className={`mt-1 block text-xs font-semibold ${isSelected ? 'text-purple-700' : dark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                {option.valueLabel}: {currency(total)}
              </span>
            </button>
          );
        })}
      </div>
      <DataTable
        title={`${selectedOption.label} credit accounts`}
        columns={['Order', 'Table', 'Item', 'Client', 'Phone', 'Waiter', 'Credit amount', 'Paid', 'Balance']}
        rows={visibleRows}
        dark={dark}
      />
    </section>
  );
}

export default function ShishaSalesReports({ dark = false }) {
  const { businessDate } = useData();
  const activeBusinessDate = businessDate || todayInKampala();
  const [session] = useState(readSession);
  const [[from, to], setRange] = useState(() => rangeForPreset('Today', activeBusinessDate));
  const [preset, setPreset] = useState('Today');
  const [report, setReport] = useState(null);
  const [activePage, setActivePage] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const heading = dark ? 'text-white' : 'text-zinc-900';
  const muted = dark ? 'text-zinc-400' : 'text-zinc-500';
  const control = dark
    ? 'border-white/10 bg-zinc-900 text-zinc-100 hover:bg-white/10'
    : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50';

  useEffect(() => {
    if (preset !== 'Custom') setRange(rangeForPreset(preset, activeBusinessDate));
  }, [activeBusinessDate, preset]);

  useEffect(() => {
    if (!session?.token) {
      setError('Sign in again to view Shisha sales.');
      setLoading(false);
      return undefined;
    }
    if (!from || !to || from > to) {
      setReport(null);
      setError('Choose a valid date range.');
      setLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    setLoading(true);
    setError('');
    setReport(null);
    const query = new URLSearchParams({ from, to });
    fetch(`${API_URL}/api/shisha/reports?${query}`, {
      headers: { Authorization: `Bearer ${session.token}` },
      signal: controller.signal,
    })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Unable to load Shisha sales.');
        return data;
      })
      .then(setReport)
      .catch(fetchError => {
        if (fetchError.name !== 'AbortError') setError(fetchError.message || 'Unable to load Shisha sales.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [from, to, session?.token]);

  function selectPreset(value) {
    setPreset(value);
    if (value !== 'Custom') setRange(rangeForPreset(value, activeBusinessDate));
  }

  function downloadPdf() {
    if (!report) return;
    downloadReportPdf({
      filename: `shisha-sales-${from}-to-${to}.pdf`,
      title: 'Shisha Sales Report',
      from,
      to,
      sections: reportSections(report),
      footerLabel: 'Shisha Sales Report',
    });
  }

  function downloadExcel() {
    if (!report) return;
    const workbook = XLSX.utils.book_new();
    const summary = report.summary || {};
    const sheets = [
      ['Summary', [
        ['Shisha Sales Report', `${from} to ${to}`],
        ['Metric', 'Value'],
        ['Orders', Number(summary.total_orders || 0)],
        ['Total sales (UGX)', Number(summary.total_sales || 0)],
        ['Gross sales before voids (UGX)', Number(summary.gross_sales || 0)],
        ['Approved voids (UGX)', Number(summary.voided_total || 0)],
        ['Approved void quantity', Number(summary.voided_quantity || 0)],
        ['Collected (UGX)', Number(summary.amount_collected || 0)],
        ['Credit payments received (UGX)', Number(summary.credit_payments_received || 0)],
        ['Outstanding (UGX)', Number(summary.total_outstanding || 0)],
        ['Partially paid orders', Number(summary.partially_paid_orders || 0)],
        ['Partially paid amount (UGX)', Number(summary.partially_paid_amount || 0)],
        ['Fully settled orders', Number(summary.fully_settled_orders || 0)],
        ['Outstanding orders', Number(summary.outstanding_orders || 0)],
      ]],
      ['Waiter Sales', [
        ['Waiter', 'Orders', 'Net sales (UGX)', 'Voided (UGX)', 'Gross sales (UGX)', 'Collected (UGX)', 'Outstanding (UGX)'],
        ...(report.by_waiter || []).map(row => [row.waiter_name, Number(row.total_orders || 0), Number(row.total_sales || 0), Number(row.voided_total || 0), Number(row.gross_sales || 0), Number(row.amount_collected || 0), Number(row.outstanding || 0)]),
      ]],
      ['Mixer Sales', [
        ['Mixer', 'Orders', 'Net sales (UGX)', 'Voided (UGX)', 'Gross sales (UGX)'],
        ...(report.by_mixer || []).map(row => [row.mixer_name, Number(row.total_orders || 0), Number(row.total_sales || 0), Number(row.voided_total || 0), Number(row.gross_sales || 0)]),
      ]],
      ['Voided Items', [
        ['Item', 'Quantity voided', 'Amount voided (UGX)'],
        ...(report.by_voided_item || []).map(row => [row.item_name, Number(row.quantity || 0), Number(row.amount || 0)]),
      ]],
      ['Payment Methods', [
        ['Payment method', 'Confirmed payments', 'Amount (UGX)'],
        ...(report.by_payment_method || []).map(row => [row.payment_method, Number(row.payment_count || 0), Number(row.amount || 0)]),
      ]],
      ['Credit Settlements', [
        ['Date', 'Order', 'Client', 'Phone', 'Waiter', 'Method', 'Amount (UGX)', 'Transaction / Reference'],
        ...(report.credit_payments || []).map(row => [
          row.confirmed_at ? new Date(row.confirmed_at).toLocaleString() : '-',
          row.reference,
          row.client_name || '-',
          row.client_phone || '-',
          row.waiter_name || '-',
          row.payment_method,
          Number(row.amount || 0),
          row.transaction_id || '-',
        ]),
      ]],
      ['Credit Accounts', [
        ['Order', 'Table', 'Item', 'Client', 'Phone', 'Waiter', 'Credit amount (UGX)', 'Paid (UGX)', 'Balance (UGX)', 'Status'],
        ...(report.credit_ledger || []).map(row => [
          row.reference,
          row.table_id || '-',
          row.item_name || 'Whole table',
          row.client_name || '-',
          row.client_phone || '-',
          row.waiter_name || '-',
          Number(row.credit_amount || 0),
          Number(row.amount_paid || 0),
          Number(row.outstanding_balance || 0),
          String(row.credit_status || '').replaceAll('_', ' '),
        ]),
      ]],
    ];
    sheets.forEach(([name, rows]) => XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name));
    XLSX.writeFile(workbook, `shisha-sales-${from}-to-${to}.xlsx`);
  }

  const summary = report?.summary || {};
  const cards = [
    ['Sales', currency(summary.total_sales), CircleDollarSign],
    ['Collected', currency(summary.amount_collected), Download],
    ['Credit received', currency(summary.credit_payments_received), CircleDollarSign],
    ['Outstanding', currency(summary.total_outstanding), CalendarDays],
    ['Orders', Number(summary.total_orders || 0).toLocaleString(), Flame],
  ];
  const sections = reportSections(report);
  const reportPages = [
    ['overview', 'Overview'],
    ['waiters', 'Sales by waiter'],
    ['mixers', 'Sales by mixer and HOD'],
    ['payments', 'Payment methods'],
    ['credits', 'Credit ledger'],
    ['credit-settlements', 'Credit payments received'],
    ['voids', 'Approved voids'],
  ];

  return (
    <section className={`space-y-6 ${dark ? 'text-zinc-100' : 'text-zinc-900'}`}>
      <header className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <p className="flex items-center gap-2 text-xs font-black uppercase tracking-[0.16em] text-amber-600"><Flame size={14} /> Shisha reports</p>
          <h1 className={`mt-1 text-2xl font-black ${heading}`}>Shisha sales</h1>
          <p className={`mt-1 text-sm ${muted}`}>{from} to {to}</p>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center xl:justify-end">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Report date range">
            {['Today', 'Yesterday', 'This Week', 'This Month', 'Custom'].map(value => (
              <button key={value} type="button" onClick={() => selectPreset(value)} aria-pressed={preset === value}
                className={`rounded-lg border px-3 py-2.5 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${preset === value ? 'border-amber-500 bg-amber-400 text-zinc-950' : control}`}>
                {value}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={downloadPdf} disabled={!report || loading}
              className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-40">
              <Download size={15} /> PDF
            </button>
            <button type="button" onClick={downloadExcel} disabled={!report || loading}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-40">
              <FileSpreadsheet size={15} /> Excel
            </button>
          </div>
        </div>
      </header>

      {preset === 'Custom' && <div className="flex flex-wrap items-end gap-3">
        <label className={`grid gap-1 text-xs font-bold ${muted}`}>From<input aria-label="From date" type="date" value={from} onChange={event => setRange(([currentFrom, currentTo]) => [event.target.value, currentTo])} className={`rounded-lg border px-3 py-2.5 text-sm ${control}`} /></label>
        <label className={`grid gap-1 text-xs font-bold ${muted}`}>To<input aria-label="To date" type="date" value={to} onChange={event => setRange(([currentFrom, currentTo]) => [currentFrom, event.target.value])} className={`rounded-lg border px-3 py-2.5 text-sm ${control}`} /></label>
      </div>}

      {error && <p role="alert" className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800">{error}</p>}
      {loading && <p role="status" className={`flex items-center gap-2 text-sm font-semibold ${muted}`}><RefreshCw size={15} className="animate-spin" /> Loading Shisha sales…</p>}

      {!loading && report && <>
        <nav className={`overflow-x-auto rounded-xl border p-1 ${dark ? 'border-white/10 bg-zinc-900' : 'border-zinc-200 bg-zinc-100'}`} role="tablist" aria-label="Shisha report pages">
          <div className="flex min-w-max gap-1">
            {reportPages.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activePage === key}
                aria-controls="shisha-report-page"
                onClick={() => setActivePage(key)}
                className={`rounded-lg px-3 py-2.5 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  activePage === key
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : dark ? 'text-zinc-300 hover:bg-white/10' : 'text-zinc-600 hover:bg-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </nav>

        <div id="shisha-report-page" role="tabpanel" aria-label={reportPages.find(([key]) => key === activePage)?.[1]}>
          {activePage === 'overview' && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
              {cards.map(([label, value, Icon]) => <article key={label} className={`flex items-center gap-3 rounded-lg border p-4 ${dark ? 'border-white/10 bg-zinc-900' : 'border-zinc-200 bg-white'}`}>
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-amber-100 text-amber-800"><Icon size={18} /></span>
                <div className="min-w-0"><p className={`text-xs font-bold uppercase ${muted}`}>{label}</p><p className={`mt-1 break-words text-base font-black leading-tight sm:text-lg ${heading}`}>{value}</p></div>
              </article>)}
            </div>
          )}
          {activePage === 'waiters' && (
            <DataTable title="Sales by waiter" columns={sections[1].columns} rows={sections[1].rows} dark={dark} />
          )}
          {activePage === 'mixers' && (
            <DataTable title="Sales by mixer and HOD" columns={sections[2].columns} rows={sections[2].rows} dark={dark} />
          )}
          {activePage === 'payments' && (
            <DataTable title="Collected by payment method" columns={sections[4].columns} rows={sections[4].rows} dark={dark} />
          )}
          {activePage === 'credits' && <CreditLedgerPage report={report} dark={dark} />}
          {activePage === 'credit-settlements' && (
            <DataTable title="Credit payments received" columns={sections[5].columns} rows={sections[5].rows} dark={dark} />
          )}
          {activePage === 'voids' && (
            <DataTable title="Approved voids by item" columns={sections[3].columns} rows={sections[3].rows} dark={dark} />
          )}
        </div>
      </>}
    </section>
  );
}