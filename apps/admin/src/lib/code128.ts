/* Code 128 (ISO/IEC 15417) for printed labels: any barcode or SKU a scanner should read back as typed.
   Pure: text in, bar widths out. Code C for an even run of digits, Code B for everything else. */

/** Bar/space widths (in modules) of symbols 0–106; each starts with a bar. 106 is the stop. */
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
] as const;

export const CODE128_PATTERNS: readonly string[] = PATTERNS;

const START_B = 104;
const START_C = 105;
const STOP = 106;

/** True when every character is printable ASCII (what Code B can carry). */
export function code128Encodable(text: string): boolean {
  return text.length > 0 && [...text].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126);
}

/** Symbol values including start, checksum and stop; null when the text can't be encoded. */
export function code128Symbols(text: string): number[] | null {
  if (!code128Encodable(text)) return null;
  const digitsOnly = /^\d+$/.test(text) && text.length % 2 === 0;
  const values: number[] = digitsOnly
    ? [START_C, ...(text.match(/\d\d/g) ?? []).map(Number)]
    : [START_B, ...[...text].map((c) => c.charCodeAt(0) - 32)];
  const check = values.reduce((sum, v, i) => sum + v * (i === 0 ? 1 : i), 0) % 103;
  return [...values, check, STOP];
}

/** Widths of alternating bars and spaces (bar first), with no quiet zone. */
export function code128Widths(text: string): number[] | null {
  const symbols = code128Symbols(text);
  if (!symbols) return null;
  return symbols.flatMap((s) => [...PATTERNS[s]!].map(Number));
}
