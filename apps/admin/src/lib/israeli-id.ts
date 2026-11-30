/**
 * Israeli company / ID / licensed-dealer number: 9 digits with a Luhn-style check digit.
 * Shorter numbers are zero-padded on the left, as the Tax Authority does.
 */
export function isValidIsraeliId(v: string): boolean {
  const d = v.replace(/[\s-]/g, '');
  if (!/^\d{5,9}$/.test(d)) return false;
  const s = d.padStart(9, '0');
  const sum = [...s].reduce((acc, ch, i) => {
    const n = Number(ch) * ((i % 2) + 1);
    return acc + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}
