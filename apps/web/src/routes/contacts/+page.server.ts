import type { PageServerLoad } from './$types';
import { readState } from '$lib/server/aados-store';
import { contactLabels, contactList } from '$lib/server/contacts';

// Personal Google Contacts + Messages sender groups (e.g. "Atrium notifications").
export const load: PageServerLoad = async ({ locals }) => {
  const state = await readState();
  const google = state.accounts.filter((a) => a.provider === 'gmail' && a.contacts && !a.contactsOff);
  const [people, labels] = google.length ? await Promise.all([contactList().catch(() => []), contactLabels().catch(() => [])]) : [[], []];
  return {
    people, labels, records: people.flatMap((p) => p.records),
    contactsOn: google.length > 0, accounts: google.map((a) => a.email),
    errors: state.accounts.filter((a) => (a.lastError || '').startsWith('Contacts:')).map((a) => `${a.email}: ${a.lastError}`),
    owner: Boolean(locals.user?.owner), contactsWrite: google.some((a) => a.contactsWrite), contactsReconnect: google.some((a) => !a.contactsWrite),
    contactAccounts: google.map((a) => ({ id: a.id, email: a.email, writable: Boolean(a.contactsWrite) }))
  };
};
