export const ACCOUNTANT_SECTION_PATHS = Object.freeze({
  DASHBOARD: "dashboard",
  PHYSICAL_COUNT: "physical-count",
  LIVE_AUDIT: "live-audit",
  CREDITS: "credits",
  DEPARTMENT_REPORTS: "department-reports",
  SHISHA_SALES: "shisha-sales",
  MENU_PROFITABILITY: "menu-profitability",
  REPORTS: "reports",
  INVENTORY: "inventory",
  STAFF_PERFORMANCE: "staff-performance",
  SYSTEM_CONFIGURATION: "system-configuration",
  END_OF_SHIFT: "end-of-shift",
  REOPEN_DAY: "reopen-day",
});

export function getAccountantSectionUrl(section) {
  const sectionPath = ACCOUNTANT_SECTION_PATHS[section];
  if (!sectionPath) {
    throw new Error(`Unknown accountant section: ${section}`);
  }
  return `/accountant/${sectionPath}`;
}

export function resolveAccountantLocation(pathname) {
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] !== "accountant") return null;

  if (segments[1] === "inventory") {
    return { section: "INVENTORY", canonicalUrl: pathname };
  }

  const section = Object.keys(ACCOUNTANT_SECTION_PATHS).find(
    key => ACCOUNTANT_SECTION_PATHS[key] === segments[1]
  );
  if (!section || segments.length !== 2) return null;

  return {
    section,
    canonicalUrl: getAccountantSectionUrl(section),
  };
}
