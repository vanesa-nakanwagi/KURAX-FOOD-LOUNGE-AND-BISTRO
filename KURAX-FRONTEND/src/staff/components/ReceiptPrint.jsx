import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

function formatAmount(value) {
  return Number(value || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDate(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('en-GB');
}

function formatTime(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime())
    ? '-'
    : date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

export default function ReceiptPrint({ receipt, onClose }) {
  const qrValue = typeof receipt?.qrCode === 'string' ? receipt.qrCode.trim() : '';
  const [qrState, setQrState] = useState({ value: '', image: '', error: '' });
  const qrImage = qrState.value === qrValue ? qrState.image : '';
  const qrError = qrState.value === qrValue ? qrState.error : '';
  const qrReady = !qrValue || Boolean(qrImage || qrError);

  useEffect(() => {
    if (!qrValue) {
      setQrState({ value: '', image: '', error: '' });
      return undefined;
    }

    if (/^data:image\/(?:png|svg\+xml);base64,/i.test(qrValue)) {
      setQrState({ value: qrValue, image: qrValue, error: '' });
      return undefined;
    }

    let active = true;
    setQrState({ value: qrValue, image: '', error: '' });
    QRCode.toDataURL(qrValue, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 256,
    }).then((image) => {
      if (active) setQrState({ value: qrValue, image, error: '' });
    }).catch((error) => {
      console.error('Could not generate EFRIS receipt QR code:', error);
      if (active) {
        setQrState({
          value: qrValue,
          image: '',
          error: 'Receipt QR code could not be generated.',
        });
      }
    });

    return () => {
      active = false;
    };
  }, [qrValue]);

  useEffect(() => {
    if (!receipt || receipt.efrisLoading || !qrReady) return undefined;
    const timer = window.setTimeout(() => window.print(), 250);
    return () => window.clearTimeout(timer);
  }, [receipt?.efrisLoading, receipt?.reference, receipt?.date, qrReady]);

  if (!receipt) return null;

  const receivedAmount = Number(receipt.amountReceived ?? receipt.total ?? 0);
  const tenderedAmount = Number(receipt.tenderedAmount ?? receivedAmount);
  const changeDue = Number(receipt.changeDue ?? Math.max(0, tenderedAmount - receivedAmount));
  const isFiscalized = String(receipt.efrisStatus || receipt.efris_status || '').toLowerCase() === 'fiscalized';
  const taxDetails = Array.isArray(receipt.taxDetails)
    ? receipt.taxDetails
    : Array.isArray(receipt.efris_tax_details)
      ? receipt.efris_tax_details
      : [];

  return (
    <>
      <style>{`
        @media print {
          @page { size: 80mm auto; margin: 0; }
          body * { visibility: hidden !important; }
          .receipt-print-backdrop,
          .receipt-print-document,
          .receipt-print-document * { visibility: visible !important; }
          .receipt-print-backdrop {
            position: absolute !important;
            inset: 0 !important;
            display: block !important;
            overflow: visible !important;
            padding: 0 !important;
            background: #fff !important;
          }
          .receipt-print-document {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 80mm !important;
            max-width: 80mm !important;
            margin: 0 !important;
            padding: 3mm !important;
            border: 0 !important;
            box-shadow: none !important;
            color: #000 !important;
            font: 10px/1.35 Consolas, monospace !important;
          }
          .receipt-print-actions { display: none !important; }
        }
      `}</style>
      <div className="receipt-print-backdrop fixed inset-0 z-[1000] grid place-items-center overflow-y-auto bg-black/50 p-4">
        <section className="receipt-print-document w-full max-w-sm bg-white p-5 font-mono text-xs text-black shadow-2xl">
          <header className="text-center">
            <h1 className="text-sm font-black uppercase tracking-widest">
              {receipt.title || 'TAX E-RECEIPT'}
            </h1>
            <p className="mt-1 text-sm font-black uppercase">KURAX FOOD LOUNGE AND BISTRO</p>
          </header>

          <div className="receipt-divider my-2 border-y border-dashed border-black py-2">
            <p>Date: {formatDate(receipt.date)}</p>
            <p>Time: {formatTime(receipt.date)}</p>
            {receipt.table && <p>Table: {receipt.table}</p>}
            <p>Ticket No: {receipt.reference || '-'}</p>
            {receipt.staff && <p>Waiter: {receipt.staff}</p>}
            {receipt.customer && <p>Customer: {receipt.customer}</p>}
          </div>

          <div className="space-y-1">
            {(receipt.items || []).map((item, index) => (
              <div key={`${item.name}-${index}`} className="grid grid-cols-[1fr_auto] gap-2">
                <span className="break-words">- {item.quantity || 1} {item.name}</span>
                <span className="text-right">{formatAmount(item.total)}</span>
              </div>
            ))}
          </div>

          <div className="receipt-divider my-2 border-y border-dashed border-black py-2">
            {receipt.taxName && <p>Tax Name: {receipt.taxName}</p>}
            {receipt.taxAmount !== undefined && (
              <div className="flex justify-between gap-2">
                <span>Tax Amount:</span><span>{formatAmount(receipt.taxAmount)}</span>
              </div>
            )}
            {receipt.taxableAmount !== undefined && (
              <div className="flex justify-between gap-2">
                <span>Taxable Amount:</span><span>{formatAmount(receipt.taxableAmount)}</span>
              </div>
            )}
            {isFiscalized && (
              <div className="my-2 border-y border-dashed border-black py-2">
                <p className="mb-1 font-bold">VAT / Tax Breakdown</p>
                {taxDetails.length > 0 ? taxDetails.map((tax, index) => {
                  const rawRate = Number(tax.taxRate);
                  const taxRate = Number.isFinite(rawRate)
                    ? `${(rawRate > 1 ? rawRate : rawRate * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
                    : '';
                  const category = tax.taxCategory || `Tax ${tax.taxCategoryCode || ''}`;
                  return (
                    <div key={`${tax.taxCategoryCode || category}-${taxRate}-${index}`} className="mb-1 last:mb-0">
                      <div className="flex justify-between gap-2">
                        <span>{category}{taxRate ? ` (${taxRate})` : ''}</span>
                        <span>Tax: {formatAmount(tax.taxAmount)}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Net: {formatAmount(tax.netAmount)}</span>
                        <span>Gross: {formatAmount(tax.grossAmount)}</span>
                      </div>
                    </div>
                  );
                }) : <p>Tax breakdown unavailable.</p>}
              </div>
            )}

            <div className="flex justify-between gap-2 font-black">
              <span>{receipt.waivedAmount !== undefined ? 'Original Value:' : 'Total:'}</span>
              <span>{formatAmount(receipt.total)}</span>
            </div>
            {receipt.waivedAmount !== undefined && (
              <>
                <div className="flex justify-between gap-2">
                  <span>Complimentary Waiver:</span>
                  <span>-{formatAmount(receipt.waivedAmount)}</span>
                </div>
                <div className="flex justify-between gap-2 font-bold">
                  <span>Payable After Waiver:</span>
                  <span>{formatAmount(Math.max(0, Number(receipt.total || 0) - Number(receipt.waivedAmount || 0)))}</span>
                </div>
              </>
            )}
            <div className="flex justify-between gap-2 font-bold">
              <span>{receipt.paymentMethod || 'Cash'}:</span>
              <span>{formatAmount(receivedAmount)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Tendered Amount:</span><span>{formatAmount(tenderedAmount)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Change Due:</span><span>{formatAmount(changeDue)}</span>
            </div>
            {receipt.amountPaid !== undefined && (
              <div className="flex justify-between gap-2">
                <span>Total Paid:</span><span>{formatAmount(receipt.amountPaid)}</span>
              </div>
            )}
            {receipt.balance !== undefined && (
              <div className="flex justify-between gap-2">
                <span>Balance:</span><span>{formatAmount(receipt.balance)}</span>
              </div>
            )}
            {receipt.transactionId && <p className="break-words">Transaction: {receipt.transactionId}</p>}
            {receipt.confirmedBy && <p>Confirmed By: {receipt.confirmedBy}</p>}
            {receipt.fdn && <p>FDN: {receipt.fdn}</p>}
            {receipt.verificationCode && <p className="break-words">Verification: {receipt.verificationCode}</p>}
            {receipt.efrisLoading && <p>EFRIS: Fiscalizing...</p>}
          </div>

          <footer className="py-2 text-center">
            <p className="text-base font-black tracking-[0.3em]">THANK YOU</p>
            {qrValue && (
              qrImage
                ? <img src={qrImage} alt="Receipt verification QR code" className="mx-auto mt-2 h-24 w-24" />
                : qrError
                  ? <p role="alert" className="mx-auto mt-2 max-w-[12rem] text-xs">{qrError}</p>
                  : <p className="mt-2 text-xs">Generating verification QR code…</p>
            )}
          </footer>
        </section>
        <div className="receipt-print-actions fixed bottom-5 flex max-w-[95vw] flex-wrap items-center justify-center gap-3">
          {!receipt.efrisLoading && receipt.efrisError && (
            <p role="alert" className="max-w-xl rounded-lg bg-white px-4 py-3 text-sm text-red-700 shadow-lg">
              EFRIS fiscalization failed: {receipt.efrisError}
            </p>
          )}
          <button type="button" onClick={() => window.print()} className="rounded-lg bg-amber-400 px-5 py-3 text-sm font-bold text-black">
            Print receipt
          </button>
          <button type="button" onClick={onClose} className="rounded-lg bg-white px-5 py-3 text-sm font-bold text-zinc-900">
            Close
          </button>
        </div>
      </div>
    </>
  );
}
