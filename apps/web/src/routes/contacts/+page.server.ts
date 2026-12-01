import type { PageServerLoad } from './$types';
import { readState } from '$lib/server/aados-store';
import { contactList } from '$lib/server/contacts';

// Personal Google Contacts + Messages sender groups (e.g. "Atrium notifications").
export const load: PageServerLoad = async ({ locals }) => {
  const state = await readState();
  const google = state.accounts.filter((a) => a.provider === 'gmail' && a.contacts && !a.contactsOff);
  const people = google.length ? await contactList().catch(() => []) : [];
  return {
    people, records: people.flatMap((p) => p.records),
    groups: state.messageGroups ?? [],
    contactsOn: google.length > 0, accounts: google.map((a) => a.email),
    errors: state.accounts.filter((a) => (a.lastError || '').startsWith('Contacts:')).map((a) => `${a.email}: ${a.lastError}`),
    owner: Boolean(locals.user?.owner), contactsWrite: google.some((a) => a.contactsWrite), contactsReconnect: google.some((a) => !a.contactsWrite),
    contactAccounts: google.map((a) => ({ id: a.id, email: a.email, writable: Boolean(a.contactsWrite) }))
  };
};
