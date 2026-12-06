export type CreditCardTransaction = { merchant: string; amount: string; cardLast4: string; kind: 'purchase' | 'debit' | 'credit'; disputed: boolean };

const address = (sender: string) => (sender.match(/<([^>]+)>/)?.[1] || sender).trim().toLowerCase();

/** Fidelity/Elan card transaction alerts. Header-only so the CC count needs no body fetch. */
export function isCreditCardAlert(row: { sender: string; subject: string; summary: string }) {
  const from = address(row.sender);
  return (from.endsWith('@alert.fidelityrewards.com') || /cardmember service account alerts/i.test(row.sender))
    && /\b(card|purchase|transaction|debit|credit)\b/i.test(`${row.subject} ${row.summary}`);
}

/** Bank/card statement notices, excluding ordinary purchase alerts. */
export function isStatementAlert(row: { sender: string; subject: string; summary: string }) {
  return /\b(?:e-?statement|statement (?:is|was|are)|monthly statement|your statement|statement ready)\b/i.test(`${row.subject} ${row.summary}`)
    && !isCreditCardAlert(row);
}

/** Extract review facts from the body. Unknown fields remain empty instead of being guessed. */
export function parseCreditCardTransaction(text: string, disputed = false): CreditCardTransaction {
  const plain = text.replace(/\s+/g, ' ').trim();
  const merchant = (plain.match(/(?:transaction|purchase) at\s+(.+?)(?=\.(?:\s|$)|\s+(?:today|on \d|Your Fidelity|The card))/i)?.[1] || '').trim();
  const amount = plain.match(/\$\s?([\d,]+\.\d{2})\s+(?:purchase|transaction)/i)?.[1]
    || plain.match(/(?:debit|credit|purchase|transaction)\s+(?:of\s+)?\$\s?([\d,]+\.\d{2})/i)?.[1]
    || '';
  const cardLast4 = plain.match(/(?:card|account)(?: number)? ending in\s+(\d{4})/i)?.[1] || '';
  const kind = /\bcredit(?: card)? credit posted\b|\ba credit of\b/i.test(plain) ? 'credit' : /\bdebit posted\b|\ba debit of\b/i.test(plain) ? 'debit' : 'purchase';
  return { merchant, amount: amount ? `$${amount}` : '', cardLast4, kind, disputed };
}
