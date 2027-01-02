export function getInventoryPurchaseEditBlocker({
  isActive,
  availableQuantity,
  receiptQuantity,
  amountPaid,
  updatedTotal,
  supplierChanged,
  originalPaymentMethod,
  updatedPaymentMethod,
}) {
  if (!isActive) return 'The inventory item is inactive and cannot be safely edited.';
  if (
    !Number.isFinite(Number(availableQuantity))
    || !Number.isFinite(Number(receiptQuantity))
    || Number(availableQuantity) + 0.0001 < Number(receiptQuantity)
  ) {
    return 'The full purchased quantity is not available in stock, so this receipt cannot be edited safely.';
  }
  if (Number(updatedTotal) + 0.001 < Number(amountPaid || 0)) {
    return 'The updated total cannot be lower than the amount already paid to the supplier.';
  }
  const paymentMethod = String(updatedPaymentMethod || '').trim().toLowerCase();
  const originalMethod = String(originalPaymentMethod || '').trim().toLowerCase();
  const isSupplierCredit = paymentMethod.includes('credit')
    || paymentMethod.includes('payable')
    || paymentMethod.includes('supplier');
  const paymentMethodChanged = originalMethod
    ? originalMethod !== paymentMethod
    : !isSupplierCredit;
  if (Number(amountPaid || 0) > 0 && (supplierChanged || paymentMethodChanged)) {
    return 'A receipt with supplier payments cannot change supplier or payment type.';
  }
  return null;
}
