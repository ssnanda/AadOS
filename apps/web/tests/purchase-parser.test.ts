import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePurchase, readableEmailText } from '../src/lib/server/shared-purchase-parser.ts';

// Invented values in the layout of Lowe's "Your Sales Receipt": three columns side by side.
const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const order = `<table>${row('Invoice #:', '12345')}${row('Order #:', '200000000000000001')}</table><div>Total Savings : $29.50</div>`;
const pay = [['Subtotal:', '$100.00'], ['Total Fee:', '$0.00'], ['Total Tax:', '$7.00'], ['Total:', '$107.00']];
const parse = (html: string) => parsePurchase(readableEmailText(html, ''), 'lowes');

test("Lowe's sales receipt: a table per column", () => {
  const html = `${order}<table><tr><td><table>${row('PO #:', '09/10')}</table></td><td><table>${pay.map((p) => row(...p)).join('')}</table></td></tr></table>`;
  const { total, po, order: number } = parse(html);
  assert.deepEqual([total, po, number], ['$107.00', '09/10', '200000000000000001']);
});
test("Lowe's sales receipt: columns sharing one line", () => {
  assert.equal(parse(`${order}<table>${pay.map((p) => row('Location:', '1', 'Card 1234 :', '$107.00', ...p)).join('')}</table>`).total, '$107.00');
});
test("Lowe's sales receipt: hidden characters before the amount", () => {
  assert.equal(parse(`${order}<table>${pay.map(([k, v]) => row(k, `&#xA0;&#x200B;${v}`)).join('')}</table>`).total, '$107.00');
});
test('subtotal, tax and savings are never the total', () => {
  assert.equal(parse(`<p>Sub Total: $100.00</p><p>Total Tax: $7.00</p><p>Total Savings : $5.00</p>`).total, '');
});
