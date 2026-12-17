import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePurchase, purchaseVendor, readableEmailText } from '../src/lib/server/shared-purchase-parser.ts';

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

// Invented values in the layout of a Charlotte Water eBill notice.
const water = { customer: 'SAMPLE GROVE HOMEOWNERS ASSOC OF MECKLENBURG', account: '1000001-200002', due: '01/14/27', billed: '12/15/26' };
// Invented account numbers.
test('Duke Energy: a listed account number is found in any layout', () => {
  const duke = (t: string, known = ['100020003000', '100020004000']) => parsePurchase(t, 'duke-energy', known);
  const r = duke('Your bill is ready\nAccount number: 1000 2000 3000\nTotal Amount Due Jan 14, 2027 $1,234.56\nPrevious Amount Due $99.00\nBill date Dec 15, 2026');
  assert.deepEqual([r.vendor, r.total, r.bill], ['Duke Energy', '$1,234.56', { customer: '', account: '100020003000', due: 'Jan 14, 2027', billed: 'Dec 15, 2026' }]);
  assert.equal(duke('for 100020004000 thank you').bill?.account, '100020004000');
  assert.equal(duke('Account Number 999988887777 Amount due: $10.00 Due date: 01/14/2027').bill?.account, '999988887777');
  assert.equal(duke('Account ending in 3000. Amount due $10.00').bill?.account, '…3000');
  assert.equal(duke('100020003000 and 100020004000').bill, undefined, 'two listed accounts are ambiguous');
  assert.equal(duke('Ref 1000200030001').bill, undefined);
  assert.equal(duke('Previous Amount Due $99.00').total, '');
  assert.equal(purchaseVendor('Duke Energy <billing@example.duke-energy.com>'), 'duke-energy');
});
test('Charlotte Water eBill: one label and value per line', () => {
  const r = parsePurchase(readableEmailText('', `Your current Charlotte Water eBill is now ready.\n\neBill Information:\n\nCustomer Name ${water.customer},\n\nAccount Number ${water.account}\n\nAmount Due 1712.71\n\nDue Date 01/14/27,\n\nBill Date 12/15/26`), 'charlotte-water');
  assert.deepEqual([r.vendor, r.total, r.bill], ['Charlotte Water', '$1,712.71', water]);
});
test('Charlotte Water eBill: table cells', () => {
  const r = parsePurchase(readableEmailText(`<table>${row('Customer Name', water.customer)}${row('Account Number', water.account)}${row('Amount Due', '$1,712.71')}${row('Due Date', water.due)}${row('Bill Date', water.billed)}</table>`, ''), 'charlotte-water');
  assert.deepEqual([r.total, r.bill], ['$1,712.71', water]);
});
test('Charlotte Water: a credit is not an amount due, and only its own address counts', () => {
  assert.equal(parsePurchase('Amount Due -12.00', 'charlotte-water').total, '');
  assert.equal(purchaseVendor('Charlotte Water <customercare@ci.charlotte.nc.us>'), 'charlotte-water');
  assert.equal(purchaseVendor('someone@example.com', 'Charlotte Water eBill'), '');
});
