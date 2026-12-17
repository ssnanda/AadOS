import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkify } from '../src/lib/email-html.ts';

const a = (href: string, text = href) => `<a href="${href}" rel="noopener noreferrer">${text}</a>`;

test('bare URL in HTML becomes a link', () => {
  assert.equal(linkify('<td>Claim it:<br>https://s.example.com/oWe3<br>Bye</td>'), `<td>Claim it:<br>${a('https://s.example.com/oWe3')}<br>Bye</td>`);
  assert.equal(linkify('see www.example.com/a'), `see ${a('https://www.example.com/a', 'www.example.com/a')}`);
});

test('existing links, attributes, styles and comments are untouched', () => {
  for (const html of [
    '<a href="https://x.com"><b>https://x.com</b></a>', '<img src="https://x.com/a.png" alt="a > https://x.com">',
    '<style>@import "https://x.com/a.css";</style>', '<!-- https://x.com -->', 'me@www.example.com'
  ]) assert.equal(linkify(html), html);
});

test('sentence punctuation, brackets and escaped characters end the URL correctly', () => {
  assert.equal(linkify('Go to https://x.com/a.'), `Go to ${a('https://x.com/a')}.`);
  assert.equal(linkify('(https://x.com/a)'), `(${a('https://x.com/a')})`);
  assert.equal(linkify('https://x.com/a_(b)'), a('https://x.com/a_(b)'));
  assert.equal(linkify('https://x.com/?a=1&amp;b=2'), a('https://x.com/?a=1&amp;b=2'));
  assert.equal(linkify('&lt;https://x.com/a&gt;'), `&lt;${a('https://x.com/a')}&gt;`);
});
