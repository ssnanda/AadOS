import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommunities, communityFor, labelsBills, splitAccounts } from '../src/lib/community-accounts.ts';

// Invented account numbers.
test('pasted numbers: commas, lines, spaces, duplicates', () => {
  assert.deepEqual(splitAccounts('100020003000\n100020004000, 100020003000'), ['100020003000', '100020004000']);
  assert.deepEqual(splitAccounts('100020003000 100020004000'), ['100020003000', '100020004000']);
  assert.deepEqual(splitAccounts('1000 2000 3000'), ['1000 2000 3000']);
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
test('mailboxes the rule applies to', () => {
  assert.equal(labelsBills('Z-Invoice'), true, 'z-invoice until the owner chooses');
  assert.equal(labelsBills('invoice'), false);
  assert.equal(labelsBills('Mallard  Forest', ['mallard forest', 'Mallard Forest']), true);
  assert.equal(labelsBills('z-invoice', []), false, 'an empty choice turns it off');
});
