export const CASHIER_SECTION_PATHS = Object.freeze({
  PENDING: "collection",
  LIVE_QUEUE: "live-queue",
  PASTRIES: "pastry-orders",
  CLOSED: "order-status",
  TABLES: "tables",
  COMPS: "comp-requests",
  CREDITS: "credit-ledger",
  "PETTY CASH": "petty-cash",
  CASHBOOK: "cashbook",
  REPORTS: "reports",
  DELIVERIES: "deliveries",
  REJECTED_WEB: "rejected-web-requests",
});

const ORDER_STATUSES = ["PENDING", "DELAYED", "CLOSED"];

export function getCashierSectionUrl(section, orderStatus = "CLOSED") {
  const sectionPath = CASHIER_SECTION_PATHS[section];
  if (!sectionPath) {
    throw new Error(`Unknown cashier section: ${section}`);
  }

  if (section !== "CLOSED") return `/cashier/${sectionPath}`;
  if (!ORDER_STATUSES.includes(orderStatus)) {
    throw new Error(`Unknown cashier order status: ${orderStatus}`);
  }
  return `/cashier/${sectionPath}/${orderStatus.toLowerCase()}`;
}

export function resolveCashierLocation(pathname) {
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] !== "cashier") return null;

  const section = Object.keys(CASHIER_SECTION_PATHS).find(
    key => CASHIER_SECTION_PATHS[key] === segments[1]
  );
  if (!section) return null;

  const orderStatus = section === "CLOSED" && ORDER_STATUSES.includes(segments[2]?.toUpperCase())
    ? segments[2].toUpperCase()
    : "CLOSED";

  return {
    section,
    orderStatus,
    canonicalUrl: getCashierSectionUrl(section, orderStatus),
  };
}
