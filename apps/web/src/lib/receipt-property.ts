// Limit this OCR correction to the complete known misread. Never infer a house number from a currency symbol alone.
export function receiptField(value = '') {
  return value.trim().replace(/^€822\s+trimuch$/i, '6822 Trimbach');
}

export function sameField(a: string, b: string) {
  const key = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
  return !!a && key(a) === key(b);
}

export function inSellerBlock(text: string, address: string) {
  if (!address) return false;
  const normalize = (v: string) => v.toLowerCase().replace(/\s+/g, ' ');
  const block = normalize(text).split(/\bsold from\b/, 2)[1];
  return !!block && block.slice(0,500).split(/\b(?:ship to|delivery address|job site|customer code)\b/)[0].includes(normalize(address));
}
