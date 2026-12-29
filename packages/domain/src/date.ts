/** 本地时区的 YYYY-MM-DD（与工作区「今天」口径一致，用于记忆创建日期展示）。 */
export function localDate(ts: number | Date): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
