const SOMPI = 100_000_000n;

/** sompi → "8,400,000,000.1234" (decimals trimmed, at most `places`) */
export function dah(sompi: string | bigint | null | undefined, places = 8): string {
  if (sompi == null) return '';
  const v = typeof sompi === 'bigint' ? sompi : BigInt(sompi);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = (a / SOMPI).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (a % SOMPI).toString().padStart(8, '0').slice(0, places).replace(/0+$/, '');
  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
}

/** a plain decimal number of DAH ("8400000000.5") → with thousands separators */
export function grouped(decimal: string, places = 8): string {
  const [whole, frac = ''] = decimal.split('.');
  const f = frac.slice(0, places).replace(/0+$/, '');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? '.' + f : '');
}

export const int = (n: number) => Math.round(n).toLocaleString('en-US');

export function hashrate(h: number): string {
  const units = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s', 'EH/s'];
  let i = 0;
  while (h >= 1000 && i < units.length - 1) { h /= 1000; i++; }
  return `${h >= 100 ? h.toFixed(0) : h >= 10 ? h.toFixed(1) : h.toFixed(2)} ${units[i]}`;
}

export function compact(n: number): string {
  const units = ['', 'K', 'M', 'G', 'T', 'P', 'E'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)}${units[i]}`;
}

export function age(ms: number | null, now: number): string {
  if (!ms) return '';
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export const when = (ms: number | null) =>
  ms ? new Date(ms).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';

export const short = (text: string, head = 8, tail = 6) => (text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`);

/** dahba1q… addresses keep their start readable */
export const shortAddress = (text: string) => {
  const at = text.indexOf('1') + 1;
  return `${text.slice(0, at + 6)}…${text.slice(-6)}`;
};
