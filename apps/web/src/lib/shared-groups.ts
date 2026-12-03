// The two sides of the business, each with its own menu entry (`nav`) and "All" list on Shared mailboxes. Mailboxes are matched by their Zoho
// name (case and spaces ignored); one not listed here shows under "Other".
export const SHARED_GROUPS = [
  { id: 'nanda', name: 'Nanda & Company', nav: 'SM NAC', boxes: ['hoa', 'insurance', 'invoice', 'sec8', 'VO', 'NC Registered Agent', 'leads'] },
  { id: 'wozig', name: 'Wozig', nav: 'SM Wozig', boxes: ['w-fountain', 'z-insurance', 'z-invoice', 'z-sales', 'closing', 'do not reply', 'Mallard Forest', 'team', 'z-grenelefe', 'z-mason', 'z-mcc', 'legal'] }
] as const;
const key = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
const OWNER = new Map<string, string>(SHARED_GROUPS.flatMap((g) => g.boxes.map((b) => [key(b), g.id])));
/** Group id of a mailbox by its name, or '' when it belongs to neither. */
export const groupOf = (boxName: string) => OWNER.get(key(boxName)) || '';
/** Invoice mailboxes: their emails get a Paid or Unpaid tag (quick button, and a tab for emails that have neither). */
export const PAYMENT_BOXES = ['invoice', 'z-invoice'];
export const PAYMENT_TAGS = ['paid', 'unpaid'];
export const isPaymentBox = (boxName: string) => PAYMENT_BOXES.includes(key(boxName));
