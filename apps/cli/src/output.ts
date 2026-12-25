/**
 * Output rendering shared by every command. Commands return plain rows and
 * never print, so the table/JSON choice lives in one place and a script can
 * rely on `--output json` being the only thing on stdout.
 */
export type OutputFormat = "table" | "json";

export type Row = object;

export function parseOutputFormat(value: string | undefined): OutputFormat {
  if (value === undefined || value === "table") return "table";
  if (value === "json") return "json";
  throw new UsageError(`Unknown output format "${value}". Use "table" or "json".`);
}

/** A mistake in how the command was invoked; exits with a usage code, not a server-error code. */
export class UsageError extends Error {}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/** Strips control characters so server-supplied text cannot inject terminal escape sequences. */
function sanitize(text: string): string {
  // eslint-disable-next-line no-control-regex -- matching control characters is the point of this regex
  return text.replace(/[\u0000-\u001f\u007f]/g, " ");
}

export function renderTable(rows: readonly Row[], columns: readonly string[]): string {
  if (rows.length === 0) return "(no results)\n";
  const body = rows.map((row) =>
    columns.map((column) => sanitize(cell((row as Record<string, unknown>)[column]))),
  );
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...body.map((line) => (line[index] ?? "").length)),
  );
  const format = (line: readonly string[]): string =>
    line
      .map((value, index) => value.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  return (
    [
      format(columns.map((column) => column.toUpperCase())),
      format(widths.map((width) => "-".repeat(width))),
      ...body.map(format),
    ].join("\n") + "\n"
  );
}

export function renderJson(value: unknown): string {
  return `${JSON.stringify(value ?? null, null, 2)}\n`;
}

export function render(
  format: OutputFormat,
  rows: readonly Row[],
  columns: readonly string[],
): string {
  return format === "json" ? renderJson(rows) : renderTable(rows, columns);
}
