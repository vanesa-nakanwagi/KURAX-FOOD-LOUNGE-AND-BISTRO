function createSubmissionKey() {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error("Secure order submission is unavailable in this browser. Reload the page and try again.");
  }

  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function getPendingSubmissionStorageKey(staffId) {
  return `kurax_pending_order_submission_${staffId}`;
}

export function getOrderSubmissionKey(staffId, orderData) {
  const storageKey = getPendingSubmissionStorageKey(staffId);
  const fingerprint = JSON.stringify({
    staffRole: orderData.staffRole,
    tableName: orderData.tableName,
    items: orderData.items,
    total: orderData.total,
  });
  const stored = localStorage.getItem(storageKey);

  if (stored) {
    let pending;
    try {
      pending = JSON.parse(stored);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      localStorage.removeItem(storageKey);
    }

    if (pending?.fingerprint === fingerprint && typeof pending.key === "string" && pending.key) {
      return pending.key;
    }
  }

  const key = createSubmissionKey();
  localStorage.setItem(storageKey, JSON.stringify({ key, fingerprint }));
  return key;
}

export function clearOrderSubmissionKey(staffId, key) {
  const storageKey = getPendingSubmissionStorageKey(staffId);
  const stored = localStorage.getItem(storageKey);
  if (!stored) return;

  let pending;
  try {
    pending = JSON.parse(stored);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    localStorage.removeItem(storageKey);
    return;
  }

  if (pending?.key === key) localStorage.removeItem(storageKey);
}
