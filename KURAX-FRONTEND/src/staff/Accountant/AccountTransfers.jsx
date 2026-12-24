import React, { useEffect, useState } from "react";
import { ArrowDownUp, RefreshCw } from "lucide-react";
import API_URL from "../../config/api";

function makeRequestId() {
  return globalThis.crypto?.randomUUID?.()
    || `transfer-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

async function requestJSON(url, options = {}) {
  let token = "";
  try {
    token = JSON.parse(localStorage.getItem("kurax_user") || "{}").token || "";
  } catch {
    token = "";
  }
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

export default function AccountTransfers({ businessDate }) {
  const [accounts, setAccounts] = useState([]);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({
    request_id: makeRequestId(),
    transaction_date: businessDate,
    source_account_code: "",
    destination_account_code: "",
    amount: "",
    reference_number: "",
    description: "",
  });

  useEffect(() => {
    setForm((current) => ({ ...current, transaction_date: businessDate }));
  }, [businessDate]);

  useEffect(() => {
    let active = true;
    const loadAccounts = async () => {
      setLoadingAccounts(true);
      setError("");
      try {
        const result = await requestJSON(`${API_URL}/api/accountant/accounting/transfers/options`);
        if (active) {
          setAccounts(result.accounts || []);
          setForm((current) => ({
            ...current,
            source_account_code: current.source_account_code || result.accounts?.[0]?.code || "",
            destination_account_code: current.destination_account_code
              || result.accounts?.[1]?.code
              || "",
          }));
        }
      } catch (loadError) {
        if (active) setError(loadError.message);
      } finally {
        if (active) setLoadingAccounts(false);
      }
    };
    loadAccounts();
    return () => { active = false; };
  }, []);

  const sourceAccount = accounts.find((account) => account.code === form.source_account_code);
  const destinationAccount = accounts.find((account) => account.code === form.destination_account_code);
  const amount = Number(form.amount);
  const canSubmit = Boolean(
    sourceAccount
    && destinationAccount
    && sourceAccount.code !== destinationAccount.code
    && Number.isFinite(amount)
    && amount > 0
    && form.description.trim()
    && !loadingAccounts
    && !saving
  );

  const updateForm = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  const submitTransfer = async (event) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await requestJSON(`${API_URL}/api/accountant/accounting/transfers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          amount,
          description: form.description.trim(),
          reference_number: form.reference_number.trim(),
        }),
      });
      setNotice(result.duplicate
        ? `This transfer was already posted as ${result.journal.reference}.`
        : `Transfer posted as ${result.journal.reference}. Destination debited; source credited.`);
      setForm((current) => ({
        ...current,
        request_id: makeRequestId(),
        amount: "",
        reference_number: "",
        description: "",
      }));
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const swapAccounts = () => setForm((current) => ({
    ...current,
    source_account_code: current.destination_account_code,
    destination_account_code: current.source_account_code,
  }));

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="rounded-lg border border-gray-200 bg-white p-5">
        <h3 className="text-sm font-bold uppercase text-blue-700">Transfer Between Accounts</h3>
        <p className="mt-2 text-sm text-gray-600">
          Post a balanced transfer between active cash, bank, mobile-money, clearing, or savings accounts.
          The destination is debited and the source is credited. Swap the accounts to reverse the direction.
        </p>
      </header>

      {error && <p role="alert" className="border-l-4 border-red-500 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="border-l-4 border-green-600 bg-green-50 px-4 py-3 text-sm text-green-800">{notice}</p>}

      <form onSubmit={submitTransfer} className="space-y-5 rounded-lg border border-gray-200 bg-white p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-xs font-bold uppercase text-gray-600">
            Transaction date
            <input
              required
              type="date"
              max={new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Kampala" }).format(new Date())}
              value={form.transaction_date}
              onChange={(event) => updateForm("transaction_date", event.target.value)}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm font-normal normal-case text-gray-900"
            />
          </label>
          <label className="text-xs font-bold uppercase text-gray-600">
            Amount (UGX)
            <input
              required
              type="number"
              min="0.01"
              max="9999999999.99"
              step="0.01"
              value={form.amount}
              onChange={(event) => updateForm("amount", event.target.value)}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm font-normal normal-case text-gray-900"
            />
          </label>
          <label className="text-xs font-bold uppercase text-gray-600">
            From account · credit
            <select
              required
              value={form.source_account_code}
              onChange={(event) => updateForm("source_account_code", event.target.value)}
              disabled={loadingAccounts || accounts.length === 0}
              className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-normal normal-case text-gray-900 disabled:opacity-50"
            >
              <option value="">Select source account</option>
              {accounts.map((account) => (
                <option key={account.code} value={account.code}>{account.code} · {account.name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs font-bold uppercase text-gray-600">
            To account · debit
            <select
              required
              value={form.destination_account_code}
              onChange={(event) => updateForm("destination_account_code", event.target.value)}
              disabled={loadingAccounts || accounts.length === 0}
              className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-normal normal-case text-gray-900 disabled:opacity-50"
            >
              <option value="">Select destination account</option>
              {accounts.map((account) => (
                <option key={account.code} value={account.code}>{account.code} · {account.name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs font-bold uppercase text-gray-600">
            Reference (optional)
            <input
              maxLength={100}
              value={form.reference_number}
              onChange={(event) => updateForm("reference_number", event.target.value)}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm font-normal normal-case text-gray-900"
            />
          </label>
          <label className="text-xs font-bold uppercase text-gray-600">
            Description
            <input
              required
              maxLength={500}
              value={form.description}
              onChange={(event) => updateForm("description", event.target.value)}
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm font-normal normal-case text-gray-900"
            />
          </label>
        </div>

        {sourceAccount && destinationAccount && sourceAccount.code === destinationAccount.code && (
          <p role="alert" className="text-sm font-semibold text-red-700">Choose two different accounts.</p>
        )}

        {amount > 0 && sourceAccount && destinationAccount && sourceAccount.code !== destinationAccount.code && (
          <div className="rounded-md border border-blue-100 bg-blue-50 p-4 text-sm text-gray-700">
            <p className="font-bold">Posting preview</p>
            <p className="mt-2 flex items-center gap-2">
              <span>Debit {destinationAccount.name}: UGX {amount.toLocaleString()}</span>
              <ArrowDownUp size={14} className="shrink-0 text-blue-700" />
              <span>Credit {sourceAccount.name}: UGX {amount.toLocaleString()}</span>
            </p>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={swapAccounts}
            disabled={!sourceAccount || !destinationAccount || saving}
            className="inline-flex items-center gap-2 rounded-md border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50"
          >
            <ArrowDownUp size={14} /> Swap direction
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="inline-flex items-center gap-2 rounded-md bg-yellow-500 px-4 py-2 text-sm font-bold text-black disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? <><RefreshCw size={14} className="animate-spin" /> Posting transfer…</> : "Post transfer"}
          </button>
        </div>
        <p className="text-xs text-gray-500">
          The balanced journal entry will appear in Journal Entries, General Ledger, and the audit trail.
        </p>
      </form>
    </div>
  );
}
