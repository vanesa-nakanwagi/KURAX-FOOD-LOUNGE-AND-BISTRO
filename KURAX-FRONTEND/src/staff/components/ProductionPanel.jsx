import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, LogOut, RefreshCw, X } from 'lucide-react';
import API_URL from '../../config/api';
import { useData } from '../../customer/components/context/DataContext';
import { downloadReportPdf } from '../reportExport';
import { getProductionReportPeriodDates } from './productionReportPeriods';

const STATION_LABELS = { kitchen: 'Kitchen', bar: 'Bar', barista: 'Barista' };

function kampalaDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(date);
}

function formatMoney(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

async function request(path, token, options = {}) {
  const response = await fetch(`${API_URL}/api/production${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Production request failed.');
  return data;
}

export default function ProductionPanel({ station, user, onClose }) {
  const { businessDate: systemBusinessDate } = useData();
  const businessDate = systemBusinessDate || kampalaDate();
  const [queue, setQueue] = useState([]);
  const [history, setHistory] = useState({ records: [], totals: {} });
  const isStationWorker = ['CHEF', 'BARMAN', 'BARISTA'].includes(String(user?.role || '').toUpperCase());
  const isStationHod = ['KITCHEN_HOD', 'BAR_HOD', 'BARISTA_HOD'].includes(String(user?.role || '').toUpperCase());
  const [tab, setTab] = useState(isStationWorker ? 'history' : 'queue');
  const [historyScope, setHistoryScope] = useState('mine');
  const [period, setPeriod] = useState('today');
  const [from, setFrom] = useState(businessDate);
  const [to, setTo] = useState(businessDate);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const stationName = STATION_LABELS[station];

  useEffect(() => {
    if (period === 'custom') return;
    setFrom(businessDate);
    setTo(businessDate);
  }, [businessDate, period]);

  const loadQueue = useCallback(async (orderId = null) => {
    if (!user?.token) return;
    const query = new URLSearchParams();
    if (orderId) query.set('order_id', String(orderId));
    const queryString = query.toString();
    const rows = await request(`/${station}/queue${queryString ? `?${queryString}` : ''}`, user.token);
    setQueue(rows);
  }, [station, user?.token, refreshKey]);

  const loadHistory = useCallback(async () => {
    if (!user?.token) return;
    const [start, end] = getProductionReportPeriodDates(period, from, to, businessDate);
    const query = new URLSearchParams({ from: start, to: end, station });
    if (isStationHod && historyScope === 'mine' && !user?.id) {
      throw new Error('Could not identify your staff account for an individual production report.');
    }
    if (isStationHod && historyScope === 'mine' && user?.id) query.set('staff_id', String(user.id));
    const result = await request(`/history?${query}`, user.token);
    setHistory(result);
  }, [user?.token, user?.id, period, from, to, station, businessDate, isStationHod, historyScope]);

  useEffect(() => {
    if (isStationWorker) return undefined;
    let mounted = true;
    const refresh = async (orderId = null) => {
      try {
        await loadQueue(orderId);
      } catch (err) {
        if (mounted) setError(err.message);
      }
    };
    const handleStationOrder = event => {
      if (!event.detail?.stations?.includes(station)) return;
      refresh(event.detail.order_id);
    };
    window.addEventListener('kurax:station-order-created', handleStationOrder);
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      mounted = false;
      clearInterval(timer);
      window.removeEventListener('kurax:station-order-created', handleStationOrder);
    };
  }, [loadQueue, isStationWorker, station]);

  useEffect(() => {
    if (tab !== 'history') return;
    loadHistory().catch(err => setError(err.message));
  }, [tab, loadHistory, refreshKey]);

  const ownHistory = useMemo(() => history.records || [], [history.records]);

  async function updateStatus(item, status) {
    setBusy(true);
    setError('');
    try {
      await request(`/work/${item.work_id}/status`, user.token, {
        method: 'PATCH',
        body: { status },
      });
      setRefreshKey(value => value + 1);
      await loadQueue();
      if (tab === 'history') await loadHistory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function downloadPdf() {
    const [startDate, endDate] = getProductionReportPeriodDates(period, from, to, businessDate);
    const formatDateTime = value => {
      if (!value) return '-';
      const date = new Date(value);
      return Number.isNaN(date.getTime())
        ? '-'
        : date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
    };
    const columns = [
      'Order / table',
      'Item / notes',
      'Claimed by',
      'Qty / status',
      'Values',
      'Timeline',
    ];
    const rows = ownHistory.map(item => {
      const quantity = Number(item.quantity || 0);
      const lineValue = item.item_price == null ? 'Not recorded' : formatMoney(Number(item.item_price) * quantity);
      const voidedValue = item.status === 'Voided' && item.item_price != null
        ? formatMoney(Number(item.item_price) * quantity)
        : '-';
      return [
        [`Order #${item.order_id}`, item.table_name || '-'].join('\n'),
        [item.item_name, item.item_notes].filter(Boolean).join('\n'),
        item.claimed_by || item.staff_name || 'Unclaimed',
        `Claimed: ${quantity}\nCompleted: ${Number(item.completed_quantity || 0)}\n${item.status}`,
        `Unit: ${item.item_price == null ? 'Not recorded' : formatMoney(item.item_price)}\nProduction: ${lineValue}\nVoided: ${voidedValue}`,
        `Claimed: ${formatDateTime(item.claimed_at)}\nStarted: ${formatDateTime(item.started_at)}\nCompleted: ${formatDateTime(item.completed_at)}`,
      ];
    });

    downloadReportPdf({
      filename: `${station}-production-${isStationHod ? `${historyScope}-` : ''}${startDate}-to-${endDate}.pdf`,
      title: `${stationName} ${isStationHod && historyScope === 'mine' ? 'claimed work' : 'production history'}`,
      from: startDate,
      to: endDate,
      periodText: `Period: ${startDate} to ${endDate} · ${isStationHod && historyScope === 'team' ? 'All station staff' : `Staff: ${user?.name || 'Staff'}`}`,
      companyName: 'Kurax Food Lounge & Bistro',
      footerLabel: 'Production History',
      format: 'a5',
      margin: 24,
      sections: [
        {
          title: 'Production totals',
          columns: ['Metric', 'Value'],
          rows: [
            ['Production value', formatMoney(history.totals?.production_value)],
            ['Voided total', formatMoney(history.totals?.voided_total)],
          ],
          styles: { fontSize: 10 },
        },
        {
          title: 'Work history',
          columns,
          rows,
          styles: { fontSize: 8, cellPadding: 3 },
        },
      ],
    });
  }

  return (
    <div className="fixed inset-0 z-[500] overflow-y-auto bg-zinc-100 p-4 text-zinc-900 sm:p-8">
      <div className="mx-auto max-w-6xl">
        <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-amber-800">{stationName} station</p>
            <h2 className="text-2xl font-black">Production · {user?.name || 'Staff'}</h2>
          </div>
          <div className="flex gap-2">
            <button onClick={() => setRefreshKey(value => value + 1)} className="rounded-lg border bg-white px-3 py-2 text-sm font-bold"><RefreshCw size={15} className="mr-1 inline" />Refresh</button>
            <button onClick={onClose} className="rounded-lg border bg-white px-3 py-2 text-sm font-bold">{isStationWorker ? <LogOut size={15} className="mr-1 inline" /> : <X size={15} className="mr-1 inline" />}{isStationWorker ? 'Sign out' : 'Close'}</button>
          </div>
        </header>

        {error && <p role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">{error}</p>}

        <nav className="mb-4 flex gap-2">
          {!isStationWorker && <button onClick={() => setTab('queue')} className={`rounded-lg px-4 py-2 text-sm font-bold ${tab === 'queue' ? 'bg-zinc-900 text-white' : 'bg-white'}`}>Station queue</button>}
          <button onClick={() => setTab('history')} className={`rounded-lg px-4 py-2 text-sm font-bold ${tab === 'history' ? 'bg-zinc-900 text-white' : 'bg-white'}`}>My production history</button>
        </nav>

        {tab === 'queue' && !isStationWorker ? (
          <>
          <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {queue.map(item => {
              const details = typeof item.item_details === 'string' ? JSON.parse(item.item_details) : item.item_details || {};
              const isOwner = Number(item.staff_id) === Number(user?.id);
              return (
                <article key={item.work_id} className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
                  <div className="flex justify-between gap-3">
                    <div><p className="text-xs font-black uppercase tracking-wide text-amber-800">Order #{item.order_id} · Table {item.table_name || '-'}</p><h3 className="mt-1 text-lg font-black">{item.item_name} × {item.quantity}</h3></div>
                    <span className="h-fit rounded-full bg-zinc-100 px-2 py-1 text-[10px] font-black uppercase">{item.status}</span>
                  </div>
                  {details.note && <p className="mt-2 rounded bg-amber-50 p-2 text-sm italic">{details.note}</p>}
                  <p className="mt-2 text-xs text-zinc-500">Claimed by {item.staff_name || 'Unclaimed'}{item.claimed_at ? ` · ${new Date(item.claimed_at).toLocaleString()}` : ''}</p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {isOwner && item.status === 'Claimed' && <button disabled={busy} onClick={() => updateStatus(item, 'Preparing')} className="rounded-lg bg-amber-400 px-3 py-2 text-sm font-black disabled:opacity-50">Start preparation</button>}
                    {isOwner && item.status === 'Preparing' && <button disabled={busy} onClick={() => updateStatus(item, 'Completed')} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-black text-white disabled:opacity-50">Record completed quantity</button>}
                  </div>
                </article>
              );
            })}
            {queue.length === 0 && <p className="rounded-xl border bg-white p-6 text-sm text-zinc-500">{isStationWorker ? 'You have no assigned station work.' : 'No active station work.'}</p>}
          </section>
          </>
        ) : (
          <section className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <label className="grid gap-1 text-xs font-bold">Period<select value={period} onChange={event => setPeriod(event.target.value)} className="rounded-lg border px-3 py-2 text-sm"><option value="today">Today</option><option value="yesterday">Yesterday</option><option value="week">This week</option><option value="month">This month</option><option value="custom">Custom range</option></select></label>
              {period === 'custom' && <><label className="grid gap-1 text-xs font-bold">From<input type="date" value={from} onChange={event => setFrom(event.target.value)} className="rounded-lg border px-3 py-2 text-sm" /></label><label className="grid gap-1 text-xs font-bold">To<input type="date" value={to} onChange={event => setTo(event.target.value)} className="rounded-lg border px-3 py-2 text-sm" /></label></>}
              <button onClick={() => { loadHistory().catch(err => setError(err.message)); }} className="rounded-lg bg-zinc-900 px-3 py-2 text-sm font-bold text-white">Apply</button>
              {isStationHod && (
                <>
                  <button type="button" onClick={() => setHistoryScope('mine')} aria-pressed={historyScope === 'mine'} className={`rounded-lg border px-3 py-2 text-sm font-bold ${historyScope === 'mine' ? 'border-zinc-900 bg-zinc-900 text-white' : 'bg-white'}`}>My claimed work</button>
                  <button type="button" onClick={() => setHistoryScope('team')} aria-pressed={historyScope === 'team'} className={`rounded-lg border px-3 py-2 text-sm font-bold ${historyScope === 'team' ? 'border-zinc-900 bg-zinc-900 text-white' : 'bg-white'}`}>All station work</button>
                </>
              )}
              <button onClick={downloadPdf} disabled={!ownHistory.length} className="rounded-lg border px-3 py-2 text-sm font-bold disabled:opacity-50"><FileText size={15} className="mr-1 inline" />Download PDF</button>
            </div>
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-10">
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Orders handled <b className="block text-lg">{history.totals?.orders_handled || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Items claimed <b className="block text-lg">{history.totals?.items_claimed || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Items started <b className="block text-lg">{history.totals?.items_started || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Items completed <b className="block text-lg">{history.totals?.items_completed || 0}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Quantity claimed <b className="block text-lg">{history.totals?.quantity_claimed || 0}</b></p>
              <p className="rounded-lg bg-amber-50 p-3 text-xs">Production value <b className="block text-lg">{formatMoney(history.totals?.production_value)}</b></p>
              <p className="rounded-lg bg-rose-50 p-3 text-xs">Items voided <b className="block text-lg">{history.totals?.items_voided || 0} · {history.totals?.quantity_voided || 0}</b></p>
              <p className="rounded-lg bg-rose-50 p-3 text-xs">Voided total <b className="block text-lg">{formatMoney(history.totals?.voided_total)}</b></p>
              <p className="rounded-lg bg-zinc-50 p-3 text-xs">Quantity completed <b className="block text-lg">{history.totals?.quantity_completed || 0}</b></p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1350px] border-collapse text-left text-sm">
                <thead><tr className="border-b text-xs uppercase text-zinc-500"><th className="p-2">Order / table</th><th className="p-2">Item / notes</th><th className="p-2">Claimed by</th><th className="p-2">Unit price</th><th className="p-2">Claimed value</th><th className="p-2">Voided total</th><th className="p-2">Qty</th><th className="p-2">Completed</th><th className="p-2">Status</th><th className="p-2">Claimed</th><th className="p-2">Started</th><th className="p-2">Completed</th></tr></thead>
                <tbody>{ownHistory.map(item => <tr key={item.work_id} className={`border-b last:border-0 ${item.status === 'Voided' ? 'bg-rose-50 text-rose-900' : ''}`}><td className="p-2">#{item.order_id} · {item.table_name || '-'}</td><td className="p-2">{item.item_name}{item.item_notes && <small className="block text-zinc-500">{item.item_notes}</small>}</td><td className="p-2">{item.claimed_by || item.staff_name || 'Unclaimed'}</td><td className="p-2">{item.item_price == null ? 'Not recorded' : formatMoney(item.item_price)}</td><td className="p-2">{item.item_price == null ? 'Not recorded' : formatMoney(Number(item.item_price) * Number(item.quantity || 0))}</td><td className="p-2">{item.status === 'Voided' && item.item_price != null ? formatMoney(Number(item.item_price) * Number(item.quantity || 0)) : '-'}</td><td className="p-2">{item.quantity}</td><td className="p-2">{item.completed_quantity}</td><td className="p-2">{item.status}</td><td className="p-2">{item.claimed_at ? new Date(item.claimed_at).toLocaleString() : '-'}</td><td className="p-2">{item.started_at ? new Date(item.started_at).toLocaleString() : '-'}</td><td className="p-2">{item.completed_at ? new Date(item.completed_at).toLocaleString() : '-'}</td></tr>)}</tbody>
              </table>
              {ownHistory.length === 0 && <p className="py-6 text-sm text-zinc-500">No claimed work for this period.</p>}
            </div>
          </section>
        )}
      </div>

    </div>
  );
}
