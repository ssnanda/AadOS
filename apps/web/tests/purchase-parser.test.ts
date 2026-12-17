import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergePurchase, parsePurchase, pdfLines, purchaseVendor, readableEmailText } from '../src/lib/server/shared-purchase-parser.ts';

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

// A one-page PDF with each text at its x, y. Columns are written one after the other, as some generators do.
function pdfOf(items: [number, number, string][]) {
  const stream = items.map(([x, y, s]) => `BT /F1 10 Tf ${x} ${y} Td (${s}) Tj ET`).join('\n');
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; }), xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}
test('Duke Energy consolidated statement: every account with the amount on its line', async () => {
  const lines = await pdfLines(pdfOf([[50, 700, 'Account Number'], [50, 680, '910000000001'], [50, 660, '9100 0000 0002'], [50, 640, '910000000003'], [400, 700, 'Amount Due'], [400, 680, '$1,045.67'], [400, 660, '$20.00'], [400, 640, '$3.33'], [300, 680, '01/05/2027'], [300, 660, '01/05/2027'], [300, 640, '01/05/2027']]));
  const pdf = parsePurchase(lines, 'duke-energy', ['910000000001']), body = parsePurchase('Your most recent bills are ready. Please see the attached bill summary.', 'duke-energy');
  const r = mergePurchase(body, pdf, parsePurchase(lines.replace(/\n/g, ' '), 'duke-energy'));
  assert.equal(r.total, '$1,069.00');
  assert.deepEqual(r.bill, { customer: '', account: '', due: '01/05/2027', billed: '', accounts: [{ number: '910000000001', amount: '$1,045.67' }, { number: '910000000002', amount: '$20.00' }, { number: '910000000003', amount: '$3.33' }] });
});
test('Duke Energy consolidated statement: doubtful amounts stay empty', () => {
  const r = parsePurchase('910000000001 $10.00 $12.00\n910000000002 -$5.00\nTotal Amount Due $7.00', 'duke-energy');
  assert.deepEqual([r.total, r.bill?.accounts?.map((a) => a.amount)], ['$7.00', ['', '-$5.00']]);
});

test('Duke Energy Billing Summary: amounts and dates by column heading', async () => {
  const columns = [60, 180, 300, 420, 520], table = [['Account Number', 'Billing Date', 'Prior Balance', 'Amount Due', 'Due Date'], ['910000000001', 'Dec. 10, 2026', '$0.00', '$34.00', 'Jan. 4, 2027'], ['910000000002', 'Dec. 10, 2026', '$12.50', '$1,223.73', 'Jan. 4, 2027'], ['910000000003', 'Dec. 10, 2026', '-$5.00', '$82.64', 'Jan. 4, 2027']];
  // Column by column, so reading order alone would mix the rows up.
  const items = columns.flatMap((x, c) => table.map((r, i): [number, number, string] => [x, 700 - i * 16, r[c]]));
  const bytes = pdfOf([[60, 730, 'Billing Summary'], ...items]), lines = await pdfLines(bytes);
  const r = mergePurchase(parsePurchase(lines, 'duke-energy', ['910000000002']), parsePurchase(lines.replace(/\n/g, ' '), 'duke-energy', ['910000000002']));
  assert.equal(r.total, '$1,340.37');
  assert.deepEqual([r.bill?.due, r.bill?.billed, r.bill?.account], ['Jan. 4, 2027', 'Dec. 10, 2026', '']);
  assert.deepEqual(Object.fromEntries(r.bill!.accounts!.map((a) => [a.number, a.amount])), { 910000000001: '$34.00', 910000000002: '$1,223.73', 910000000003: '$82.64' });
  // Only one account on the statement: the same table, read as a single bill.
  const single = parsePurchase('Billing Summary\n' + table.slice(0, 2).map((x) => x.join(' ')).join('\n'), 'duke-energy');
  assert.deepEqual([single.total, single.bill?.account ?? '', single.bill?.due], ['$34.00', '910000000001', 'Jan. 4, 2027']);
});
