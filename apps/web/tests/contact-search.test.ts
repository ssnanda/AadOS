import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duplicateGroups, labelTiles, NO_LABEL, searchPeople } from '../src/lib/server/contact-search.ts';

const rec = (id: string, name: string, groupIds: string[] = [], phones: string[] = [], emails: string[] = [], accountId = 'a1') =>
  ({ resourceName: `people/${id}`, etag: '', name, firstName: '', lastName: '', phones, emails, groupIds, accountId, accountEmail: 'me@x.com' });
const person = (r: ReturnType<typeof rec>) => ({ name: r.name, phones: r.phones, emails: r.emails, sources: [], records: [r] });
const labels = [{ accountId: 'a1', accountEmail: 'me@x.com', resourceName: 'contactGroups/fam', etag: '', name: 'Family', memberCount: 1 }];
const people = [
  person(rec('1', 'Alice Smith', ['contactGroups/fam', 'contactGroups/myContacts'])),
  person(rec('2', 'Bob Jones', ['contactGroups/myContacts'], ['+1 980 555 1234'])),
  person(rec('3', 'Carol King'))
];

test('tiles count custom labels and contacts with none (system groups ignored)', () => {
  assert.deepEqual(labelTiles(people, labels).map((t) => [t.id, t.count]), [[NO_LABEL, 2], ['contactGroups/fam', 1]]);
});

test('default page is unlabeled contacts; a label tile filters; search spans everyone', () => {
  assert.deepEqual(searchPeople(people, labels, {}).people.map((p) => p.name), ['Bob Jones', 'Carol King']);
  assert.deepEqual(searchPeople(people, labels, { label: 'contactGroups/fam' }).people.map((p) => p.name), ['Alice Smith']);
  assert.deepEqual(searchPeople(people, labels, { q: 'alice', label: NO_LABEL }).people.map((p) => p.name), ['Alice Smith']);
  assert.deepEqual(searchPeople(people, labels, { q: '555' }).people.map((p) => p.name), ['Bob Jones']);
});

test('pages are capped and report the full match count', () => {
  const many = Array.from({ length: 450 }, (_, i) => person(rec(String(i), `Person ${i}`)));
  const page = searchPeople(many, [], { offset: 400 });
  assert.equal(page.total, 450);
  assert.equal(page.people.length, 50);
});

test('duplicates: same phone, same name and close names; unrelated names stay apart', () => {
  const records = [
    rec('1', 'Jonathan Miller', [], ['9805551234']), rec('2', 'J Miller', [], ['+1 (980) 555-1234']),
    rec('3', 'Katherine Doe'), rec('4', 'Katharine Doe'),
    rec('5', 'Zed Unique'), rec('6', 'Other Person', [], [], [], 'a2')
  ];
  const groups = duplicateGroups(records, [{ id: 'a1', email: 'me@x.com' }, { id: 'a2', email: 'b@x.com' }]);
  assert.deepEqual(groups.map((g) => g.records.map((r) => r.resourceName).sort()), [['people/1', 'people/2'], ['people/3', 'people/4']]);
});

test('duplicate scan stays fast with thousands of contacts', () => {
  const first = ['john', 'mary', 'james', 'linda', 'robert', 'susan', 'michael', 'karen'];
  const records = Array.from({ length: 5000 }, (_, i) => rec(String(i), `${first[i % first.length]} Surname${i}`));
  const started = Date.now();
  duplicateGroups(records, [{ id: 'a1', email: 'me@x.com' }]);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`);
});
