import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCreditCardAlert, isStatementAlert, parseCreditCardTransaction } from '../src/lib/credit-card.ts';

test('parses a Fidelity card-not-present purchase', () => {
  const text = "Your card was used to make a transaction at TME*Reader's Digest. Your Fidelity card ending in 2735 was used to make a $64.95 purchase today.";
  assert.deepEqual(parseCreditCardTransaction(text), { merchant: "TME*Reader's Digest", amount: '$64.95', cardLast4: '2735', kind: 'purchase', disputed: false });
});

test('parses posted card debits and credits without inventing a merchant', () => {
  assert.deepEqual(parseCreditCardTransaction('Account Number ending in 2735 A debit of $323.56 has been posted to your account.'), { merchant: '', amount: '$323.56', cardLast4: '2735', kind: 'debit', disputed: false });
  assert.equal(parseCreditCardTransaction('Account Number ending in 2735 A credit of $3.76 has been posted to your account.').kind, 'credit');
});

test('separates card transactions from statement notices', () => {
  const sender = 'Cardmember Service Account Alerts <fidelityealerts@alert.fidelityrewards.com>';
  assert.equal(isCreditCardAlert({ sender, subject: 'Fidelity Credit Card Credit Posted', summary: 'A credit of $3.76' }), true);
  assert.equal(isStatementAlert({ sender, subject: 'Your credit card statement is ready', summary: '' }), true);
  assert.equal(isCreditCardAlert({ sender, subject: 'Your credit card statement is ready', summary: '' }), false);
});
