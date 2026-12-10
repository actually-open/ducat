/** The ten digits of a US number, grouped as far as they have been typed: (415) 555-0100. */
function us(digits: string): string {
  const n = digits.slice(0, 10);
  if (!n) return '';
  if (n.length <= 3) return `(${n}`;
  if (n.length <= 6) return `(${n.slice(0, 3)}) ${n.slice(3)}`;
  return `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`;
}

/**
 * A phone number shown as it is typed. A US number is grouped, with +1 in front only when the country code
 * was typed. A number from anywhere else starts with + and is left as its digits.
 */
export function formatPhone(raw: string): string {
  const plus = raw.trim().startsWith('+');
  const digits = raw.replace(/\D/g, '');
  // no US area code starts with 1, so a leading 1 is the country code
  if (digits.startsWith('1')) return `+1 ${us(digits.slice(1))}`.trimEnd();
  if (plus) return `+${digits.slice(0, 15)}`;
  return us(digits);
}

/** The number in the form the phone network uses, +14155550100, or null while it is incomplete. */
export function toE164(raw: string): string | null {
  const plus = raw.trim().startsWith('+');
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('1')) return digits.length === 11 ? `+${digits}` : null;
  if (plus) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  return digits.length === 10 ? `+1${digits}` : null;
}
