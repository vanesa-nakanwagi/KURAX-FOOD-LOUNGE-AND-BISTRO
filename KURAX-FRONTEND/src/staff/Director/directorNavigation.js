export const DIRECTOR_SECTION_PATHS = Object.freeze({
  TARGETS: "dashboard",
  OVERVIEW: "overview",
  RECONCILIATION: "reconciliation",
  MENU_PROFITABILITY: "menu-profitability",
  PERFORMANCE: "staff-performance",
  DEPARTMENT_REPORTS: "department-reports",
  SHISHA_SALES: "shisha-sales",
  STAFF: "staff",
  DISCOUNTS: "discount-controls",
  RIDERS: "riders",
  AUDIT_TRAIL: "audit-trail",
  HISTORY: "history",
});

export function getDirectorSectionUrl(section) {
  const sectionPath = DIRECTOR_SECTION_PATHS[section];
  if (!sectionPath) {
    throw new Error(`Unknown director section: ${section}`);
  }
  return `/director/${sectionPath}`;
}

export function resolveDirectorLocation(pathname) {
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] !== "director" || segments.length !== 2) return null;

  const activeTab = Object.keys(DIRECTOR_SECTION_PATHS).find(
    key => DIRECTOR_SECTION_PATHS[key] === segments[1]
  );
  if (!activeTab) return null;

  return {
    activeTab,
    canonicalUrl: getDirectorSectionUrl(activeTab),
  };
}
