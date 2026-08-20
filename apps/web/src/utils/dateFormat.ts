type DateValue = string | number | Date | null | undefined;

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "numeric",
  day: "2-digit",
  year: "2-digit"
});

const timeFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit"
});

function parsedDate(value: DateValue) {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value: DateValue, fallback = "—") {
  const date = parsedDate(value);
  return date ? dateFormatter.format(date) : fallback;
}

export function formatDateTime(value: DateValue, fallback = "—") {
  const date = parsedDate(value);
  return date ? `${dateFormatter.format(date)} ${timeFormatter.format(date)}` : fallback;
}
