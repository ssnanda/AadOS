import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeNote, mergeRules, noRules, parseRules, repoName, rulesText, type Rules } from '../src/lib/rules-file.ts';

// Invented account numbers and names.
const box = (name: string, tag: string, ...accounts: string[]) => ({ box: name, list: [{ tag, accounts }] });
const status = (name: string, word: string) => ({ box: name, statuses: [{ key: word, name: word, red: false, color: '#2a9d5c', auto: [`${word} notice`] }] });
const base: Rules = { ...noRules(), parsing: [box('Bills', 'AA', '100020003000')], statuses: [status('Desk', 'later')] };

test('the file gives back the same lists', () => {
  const { rules, error } = parseRules(rulesText(base));
  assert.equal(error, '');
  assert.deepEqual(rules, base);
  assert.equal(rulesText(rules), rulesText(base));
  assert.equal(parseRules(rulesText(noRules())).error, '');
  assert.equal(parseRules(rulesText({ ...base, parsing: [{ ...base.parsing[0], since: 2024 }] })).rules.parsing[0].since, 2024);
});
test('a file from before views and the dashboard still reads; views and dashboard come back', () => {
  const old = JSON.parse(rulesText(base)); delete old.views; delete old.dashboard;
  assert.deepEqual(parseRules(JSON.stringify(old)), { rules: base, error: '' });
  const own: Rules = { ...base, views: [{ box: 'Desk', views: ['all', 'unread'] }], dashboard: { order: [...base.dashboard.order].reverse(), hidden: ['lunch'] } };
  assert.deepEqual(parseRules(rulesText(own)).rules, own);
});
test('a broken file is an error, never empty lists', () => {
  for (const bad of ['', '{', 'null', '[]', '{"version":2,"parsing":[],"statuses":[]}', '{"version":1,"parsing":[]}', '{"version":1,"parsing":[{"box":"Bills"}],"statuses":[]}', '{"version":1,"parsing":[{"list":[]}],"statuses":[]}']) assert.notEqual(parseRules(bad).error, '', bad);
  assert.match(parseRules(rulesText({ ...base, parsing: [box('Desk', 'later', '100020003000')] })).error, /Desk/);
});
test('merge: each side keeps its own changes', () => {
  const mine = { ...base, parsing: [...base.parsing, box('Mine', 'BB', '100020004000')] }, theirs = { ...base, statuses: [status('Desk', 'urgent')] };
  assert.deepEqual(mergeRules(base, mine, theirs, 'mine'), { ...base, parsing: mine.parsing, statuses: theirs.statuses });
  assert.deepEqual(mergeRules(base, base, theirs, 'mine'), theirs);
  assert.deepEqual(mergeRules(base, mine, base, 'theirs'), mine);
});
test('merge: removed on one side stays removed; both changed the same mailbox', () => {
  assert.deepEqual(mergeRules(base, base, { ...base, parsing: [] }, 'mine').parsing, []);
  assert.deepEqual(mergeRules(base, { ...base, parsing: [] }, base, 'theirs').parsing, []);
  const a = { ...base, parsing: [box('Bills', 'AA', '100020005000')] }, b = { ...base, parsing: [box('bills', 'AA', '100020006000')] };
  assert.deepEqual(mergeRules(base, a, b, 'mine').parsing, a.parsing);
  assert.deepEqual(mergeRules(base, a, b, 'theirs').parsing, b.parsing);
});
test('commit message names what changed', () => {
  assert.equal(changeNote(base, { ...base, parsing: [], statuses: [status('Desk', 'urgent')] }), 'Parsing Logic: Bills · Statuses: Desk');
  assert.equal(changeNote(base, { ...base, views: [{ box: 'Desk', views: ['all', 'unread'] }], dashboard: { order: [...base.dashboard.order].reverse(), hidden: [] } }), 'Email views: Desk · Dashboard');
  assert.equal(changeNote(base, base), 'Order changed');
});
test('repository: name or address', () => {
  assert.equal(repoName(' https://github.com/some-one/my.rules.git '), 'some-one/my.rules');
  assert.equal(repoName('some-one/rules'), 'some-one/rules');
  for (const bad of ['rules', 'a/..', 'a/b/c', 'https://example.com/a/b', 'a/b?x=1']) assert.equal(repoName(bad), '', bad);
});
