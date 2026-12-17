import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxRules, certainCommunity, checkCommunities, checkRules, communitiesNamed, communityFor, namesSql, ruleOf, splitAccounts } from '../src/lib/community-accounts.ts';

// Invented account numbers.
test('pasted numbers: commas, lines, spaces, duplicates', () => {
  assert.deepEqual(splitAccounts('100020003000\n100020004000, 100020003000'), ['100020003000', '100020004000']);
  assert.deepEqual(splitAccounts('100020003000 100020004000'), ['100020003000', '100020004000']);
  assert.deepEqual(splitAccounts('1000 2000 3000'), ['1000 2000 3000']);
});
test('the first year is kept when it is one', () => {
  const of = (since: unknown) => checkRules([{ box: 'Bills', since, list: [] }]).rules[0];
  assert.deepEqual(of(2024), { box: 'Bills', list: [], since: 2024 });
  for (const none of [undefined, 0, 'x', 99]) assert.deepEqual(of(none), { box: 'Bills', list: [] });
});
test('the list is checked before it is stored', () => {
  assert.deepEqual(checkCommunities([{ tag: ' AA ', accounts: ['100020003000'] }, { tag: '', accounts: [] }]).list, [{ tag: 'AA', accounts: ['100020003000'] }]);
  for (const bad of [[{ tag: '', accounts: ['100020003000'] }], [{ tag: 'AA', accounts: ['12'] }], [{ tag: 'Paid', accounts: [] }], [{ tag: 'AA', accounts: ['100020003000'] }, { tag: 'BB', accounts: ['1000-2000-3000'] }], [{ tag: 'AA', accounts: [] }, { tag: 'aa', accounts: [] }]]) assert.notEqual(checkCommunities(bad, ['paid']).error, '');
});
test('account number to community', () => {
  const list = [{ tag: 'AA', accounts: ['1000 2000 3000'] }, { tag: 'BB', accounts: ['100020004000', '555500003000'] }];
  assert.equal(communityFor('100020003000', list), 'AA');
  assert.equal(communityFor('100020009999', list), '');
  assert.equal(communityFor('…4000', list), 'BB');
  assert.equal(communityFor('…3000', list), '', 'fits two communities');
});
test('each mailbox has its own list', () => {
  const one = [{ tag: 'AA', accounts: ['100020003000'] }], two = [{ tag: 'BB', accounts: ['100020003000'] }];
  assert.deepEqual(boxRules({ communityAccounts: one }), [{ box: 'z-invoice', list: one }], 'the list saved before mailboxes could be chosen');
  assert.deepEqual(boxRules({ communityAccounts: one, communityBoxes: ['hoa', 'VO'] }).map((r) => [r.box, r.list]), [['hoa', one], ['VO', one]]);
  assert.deepEqual(boxRules({ parsingRules: [], communityAccounts: one }), [], 'removing every mailbox turns it off');
  const { rules } = checkRules([{ box: 'Z-Invoice', list: one }, { box: 'z-invoice', list: two }, { box: 'Mallard Forest', list: two }, { box: '' }]);
  assert.deepEqual(rules.map((r) => r.box), ['Z-Invoice', 'Mallard Forest']);
  assert.equal(communityFor('100020003000', ruleOf('mallard  forest', rules)!.list), 'BB');
  assert.equal(ruleOf('invoice', rules), undefined);
  assert.match(checkRules([{ box: 'hoa', list: [{ tag: 'Paid', accounts: [] }] }], () => ['paid']).error, /^hoa: /);
});
test('community names beside account numbers', () => {
  const { list, error } = checkCommunities([{ tag: 'AA', accounts: ['Oak Grove, OAK GROVE', '100020003000'] }, { tag: 'BB', accounts: ['Elm Creek Crossing'] }, { tag: 'CC', accounts: ['Elm Creek'] }]);
  assert.equal(error, '');
  assert.deepEqual(list[0].accounts, ['Oak Grove', '100020003000']);
  assert.notEqual(checkCommunities([{ tag: 'AA', accounts: ['ab'] }]).error, '');
  assert.notEqual(checkCommunities([{ tag: 'AA', accounts: ['Oak Grove'] }, { tag: 'BB', accounts: ['oak  grove'] }]).error, '');
  assert.deepEqual(communitiesNamed('Invoice #11 for Oak Grove HOA', list), ['AA']);
  assert.deepEqual(communitiesNamed('OAKGROVE HOA', list), ['AA']);
  assert.deepEqual(communitiesNamed('Elm Creek Crossing', list), ['BB'], 'the longer name wins');
  assert.deepEqual(communitiesNamed('Soak groves', list), []);
  const mail = { account: '', subject: 'Invoice for Oak Grove HOA', customer: '' };
  assert.equal(certainCommunity(mail, list), 'AA');
  assert.equal(certainCommunity({ ...mail, subject: 'Oak Grove and Elm Creek' }, list), '', 'two communities: reviewed by hand');
  assert.equal(communityFor('100020003000', list), 'AA');
  assert.equal(namesSql([{ tag: 'AA', accounts: ['Oak Grove', '100020003000'] }]), '\\m(oak[^a-z0-9]*grove)');
  assert.equal(namesSql([{ tag: 'AA', accounts: ['100020003000'] }]), '');
});
