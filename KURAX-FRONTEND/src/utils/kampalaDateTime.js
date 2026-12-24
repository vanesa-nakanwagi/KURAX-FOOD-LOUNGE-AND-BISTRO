const KAMPALA_TIME_ZONE = "Africa/Kampala";
const KAMPALA_UTC_OFFSET = "+03:00";

export function getKampalaDateTimeInputValue(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: KAMPALA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}

export function parseKampalaDateTimeInput(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(value || ""))) return null;
  const date = new Date(`${value}:00${KAMPALA_UTC_OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatKampalaDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Invalid date";
  return new Intl.DateTimeFormat("en-UG", {
    timeZone: KAMPALA_TIME_ZONE,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
