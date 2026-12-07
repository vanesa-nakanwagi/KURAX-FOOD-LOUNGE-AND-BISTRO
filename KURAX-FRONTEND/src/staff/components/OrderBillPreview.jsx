import React, { useEffect, useMemo, useState } from "react";
import { Receipt, X } from "lucide-react";
import {
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
} from "../../utils/orderItemAmounts";
import { isItemFullyPaid } from "../../utils/paymentStatus";

function isMeasuredPour(item) {
  return Number(item?.serving_volume_ml ?? item?.drink_serving?.volume_ml) > 0;
}

function formatUGX(amount) {
  return `UGX ${Number(amount || 0).toLocaleString()}`;
}

export default function OrderBillPreview({ tableName, items = [], theme = "dark" }) {
  const [isOpen, setIsOpen] = useState(false);
  const isDark = theme === "dark";
  const billItems = useMemo(() => (Array.isArray(items) ? items : [])
    .filter(item => item
      && item.status !== "VOIDED"
      && item.voidProcessed !== true
      && item._unitVoided !== true
      && item.creditApproved !== true
      && !isItemFullyPaid(item))
    .map((item, index) => {
      const payable = Number(getOrderItemPayableAmount(item)) || 0;
      const paid = Number(getOrderItemPaidAmount(item)) || 0;
      const amountDue = Math.max(0, payable - paid);
      const pricePending = isMeasuredPour(item) && amountDue <= 0;
      return {
        ...item,
        amountDue,
        pricePending,
        key: `${item._orderId ?? "order"}-${item._orderItemIndex ?? index}-${item._unitIndex ?? "line"}`,
      };
    })
    .filter(item => item.amountDue > 0 || item.pricePending), [items]);
  const total = billItems.reduce((sum, item) => sum + item.amountDue, 0);
  const hasPendingPrice = billItems.some(item => item.pricePending);

  useEffect(() => {
    if (isOpen && billItems.length === 0) setIsOpen(false);
  }, [isOpen, billItems.length]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const closeOnEscape = event => {
      if (event.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [isOpen]);

  if (!billItems.length) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="flex min-h-11 w-full min-w-0 items-center justify-center gap-1 rounded-lg border border-yellow-500/40 px-2 py-2 text-center text-[8px] font-black uppercase tracking-widest text-yellow-600 transition hover:bg-yellow-500/10 sm:gap-1.5 sm:px-3 sm:text-[9px]"
      >
        <Receipt size={12} /> Preview Bill
      </button>
      {isOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onMouseDown={event => {
            if (event.target === event.currentTarget) setIsOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="order-bill-title"
            className={`max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border shadow-2xl ${
              isDark ? "border-white/10 bg-zinc-900 text-white" : "border-zinc-200 bg-white text-zinc-900"
            }`}
          >
            <header className="flex items-start justify-between border-b border-current/10 p-5">
              <div>
                <p className="text-[9px] font-black uppercase tracking-[0.2em] text-yellow-600">
                  Bill preview · Not a receipt
                </p>
                <h2 id="order-bill-title" className="mt-1 text-xl font-black uppercase">
                  {tableName || "WALK-IN"}
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close bill preview"
                onClick={() => setIsOpen(false)}
                className="rounded-lg p-2 text-zinc-500 transition hover:bg-black/10 hover:text-current"
              >
                <X size={18} />
              </button>
            </header>
            <div className="space-y-3 p-5">
              {billItems.map(item => (
                <div key={item.key} className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="font-semibold">{item.name || "Order item"}</p>
                    <p className="text-xs text-zinc-500">
                      Qty {item.quantity || 1} × {item.pricePending ? "Price set by cashier" : formatUGX(item.amountDue / Number(item.quantity || 1))}
                    </p>
                  </div>
                  <p className="shrink-0 text-right font-bold">
                    {item.pricePending ? "Pending" : formatUGX(item.amountDue)}
                  </p>
                </div>
              ))}
            </div>
            <footer className="border-t border-current/10 p-5">
              <div className="flex items-center justify-between text-lg font-black">
                <span>Amount due</span>
                <span>{formatUGX(total)}{hasPendingPrice ? " +" : ""}</span>
              </div>
              {hasPendingPrice && (
                <p className="mt-1 text-xs text-zinc-500">
                  Measured pour pricing will be confirmed by the cashier.
                </p>
              )}
              <p className="mt-4 rounded-lg bg-yellow-500/10 px-3 py-2 text-xs font-semibold text-yellow-700">
                Preview only. The cashier must confirm the final bill.
              </p>
            </footer>
          </section>
        </div>
      )}
    </>
  );
}
