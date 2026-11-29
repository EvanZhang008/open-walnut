/** How Usage & Costs writes money and shares, the same in every card and table. */
export function money(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01';
  return usd.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function pct(v: number): string { return v > 0 && v < 0.1 ? '<0.1%' : `${v.toFixed(v < 10 ? 1 : 0)}%`; }

/** Rows a usage table shows before the rest fold into "N more". */
export const VISIBLE_ROWS = 8;
