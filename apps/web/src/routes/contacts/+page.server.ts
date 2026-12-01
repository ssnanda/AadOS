import type { PageServerLoad } from './$types';
import { readState } from '$lib/server/aados-store';
import { contactLabels, contactList, type ContactLabel, type Person } from '$lib/server/contacts';
import { contactLetters, labelTiles, searchPeople, type LabelTile } from '$lib/server/contact-search';

type Summary = { total: number; tiles: LabelTile[]; labels: ContactLabel[]; letters: string[]; people: Person[]; matched: number };
const empty: Summary = { total: 0, tiles: [], labels: [], letters: [], people: [], matched: 0 };

// Personal Google Contacts. The browser gets label tiles + the first page of unlabeled contacts, never the full list
// (thousands of contacts); search, other tiles and duplicates go through /contacts/api.
export const load: PageServerLoad = async ({ locals }) => {
  const state = await readState();
  const google = state.accounts.filter((a) => a.provider === 'gmail' && a.contacts && !a.contactsOff);
  // Streamed: the page renders immediately and fills in when Google Contacts arrives (first fetch can take a while).
  const contacts: Promise<Summary> = google.length
    ? Promise.all([contactList(), contactLabels().catch(() => [])]).then(([people, labels]) => {
      const first = searchPeople(people, labels, {});
      return { total: people.length, tiles: labelTiles(people, labels), labels, letters: contactLetters(people), people: first.people, matched: first.total };
    }).catch(() => empty)
    : Promise.resolve(empty);
  return {
    contacts,
    contactsOn: google.length > 0, accounts: google.map((a) => a.email),
    errors: state.accounts.filter((a) => (a.lastError || '').startsWith('Contacts:')).map((a) => `${a.email}: ${a.lastError}`),
    owner: Boolean(locals.user?.owner), contactsWrite: google.some((a) => a.contactsWrite), contactsReconnect: google.some((a) => !a.contactsWrite),
    contactAccounts: google.map((a) => ({ id: a.id, email: a.email, writable: Boolean(a.contactsWrite) }))
  };
};
