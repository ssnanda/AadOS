// Rentec "ACH Payment Failed" emails: the subject is the same for bank (ACH) and card (CC) failures;
// the body's "Message:" line tells them apart, e.g.
//   Message: ACH REJECTED: R01: Insufficient Funds      → ACH return (owner charges the tenant a fee for R01)
//   Message: CC Attempt Failed: AUTH DECLINE            → card attempt failed (no fee)
// Pure module: used by the server list and safe to unit test.

export type RentecFailure = { kind: 'ach' | 'cc'; reason: string; code: string; fee: number };

/** Fee the owner charges the tenant per ACH return code (only R01 / NSF today). */
export const ACH_FEES: Record<string, number> = { R01: 25 };

const ACH_CODES: Record<string, string> = {
  R01: 'Insufficient Funds', R02: 'Account Closed', R03: 'No Account', R04: 'Invalid Account Number', R05: 'Unauthorized Debit',
  R07: 'Authorization Revoked', R08: 'Payment Stopped', R09: 'Uncollected Funds', R10: 'Not Authorized', R16: 'Account Frozen',
  R20: 'Non-Transaction Account', R29: 'Not Authorized (Corporate)'
};

const CAPS_WORDS = String.raw`[A-Z0-9/&'-]+(?![a-z])(?:\s+[A-Z0-9/&'-]+(?![a-z]))*`;

/** Parse the plain body text (whitespace collapsed); null when there is no ACH/CC Message line. */
export function parseRentecFailure(text: string): RentecFailure | null {
  const ach = /ACH\s+REJECTED\s*:?\s*(R\d{2})?\s*:?\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})?/i.exec(text);
  if (ach) {
    const code = (ach[1] || '').toUpperCase();
    return { kind: 'ach', code, reason: ACH_CODES[code] || (ach[2] || '').trim() || 'Rejected', fee: ACH_FEES[code] || 0 };
  }
  // Card reasons are upper case ("TOO MANY FAILED TRANSACTIONS"); stop at the next mixed-case word.
  const cc = new RegExp(String.raw`CC\s+Attempt\s+Failed\s*:?\s*(${CAPS_WORDS})?`).exec(text);
  if (cc) return { kind: 'cc', code: '', reason: (cc[1] || '').trim() || 'Failed', fee: 0 };
  return null;
}
