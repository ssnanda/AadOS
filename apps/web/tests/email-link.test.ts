import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailSearchHref } from '../src/lib/email-link.ts';

test('email link: an emoji cut in half at 60 characters does not throw', () => {
  assert.equal(emailSearchHref(`${'a'.repeat(59)}🎉 party`), `/emails?view=all&q=${'a'.repeat(59)}`);
});

test('email link: whole emoji stay, a missing subject is an empty search', () => {
  assert.equal(emailSearchHref('🎉 party'), `/emails?view=all&q=${encodeURIComponent('🎉 party')}`);
  assert.equal(emailSearchHref(), '/emails?view=all&q=');
});
