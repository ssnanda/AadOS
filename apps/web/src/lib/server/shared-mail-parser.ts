import type { AadOSState, MailAccount } from './aados-store';
import { mailboxParser } from '$lib/shared-groups';
import { track } from './job-monitor.ts';
import { extractContact } from './lead-contacts';
import { sharedAttachments, sharedAttachmentBytes } from './zoho-shared';
import { extractText } from './documents/extract';

export function insuranceFields(text: string) {
  const flat = text.replace(/\s+/g, ' ');
  const renters = /\b(?:renter|tenant)(?:s['’]?|['’]s)?\s+(?:insurance|policy|coverage|liability)|\bHO[- ]?4\b/i.test(flat);
  const property = /\b(?:(?<!personal )property|homeowners?|landlord|dwelling|hazard|rental dwelling|building)\s+(?:insurance|policy|coverage|fire)|\b(?:HO[- ]?[356]|DP[- ]?[123])\b/i.test(flat);
  const certificate = /\b(?:COI|certificate of (?:liability |property )?insurance)\b/i.test(flat);
  const coverage = renters === property ? 'Needs review' : renters ? 'Renters Insurance' : 'Property Insurance';
  // Require a location label. Producer, insured mailing and certificate holder addresses are often unrelated.
  const address = flat.match(/\b(?:property address|insured (?:property(?: address)?|location|premises)|risk (?:address|location)|location of risk|address of (?:insured )?(?:property|premises)|residence premises|location of premises|covered location|premises address|property location|location address|property|premises)\s*[:#-]?\s*(\d{1,7}[a-z]?\s+[\w .’'-]{1,70}?\b(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|way|blvd|boulevard|circle|cir|place|pl|pkwy|parkway|terrace|ter|trail|trl|highway|hwy)\b\.?(?:,?\s+(?:unit|apt\.?|suite|#)\s*[\w-]+)?(?:,?\s+[a-z .'-]{2,30},?\s+[a-z]{2}\s+\d{5}(?:-\d{4})?)?)/i)?.[1] || '';
  const policy = flat.match(/\bpolicy\s*(?:number|no\.?|#)\s*:?\s*([a-z\d-]{4,32})\b/i)?.[1] || '';
  const expires = flat.match(/\b(?:expires|expiration date|policy expiration|policy exp)\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/i)?.[1] || '';
  return { Coverage: coverage, Document: certificate ? 'Certificate of insurance' : '', Property: address,
    Policy: /\d/.test(policy) ? policy : '', Expires: expires };
}

export async function parseMailbox(state: AadOSState, account: MailAccount, address: string, box: string,
  message: { id: string; subject: string; from: string; attachments: boolean }, body: string) {
  const parser = mailboxParser(box);
  if (!parser) throw new Error('No parser for this mailbox.');
  return track(parser, async job => {
    job.total++;
    let text = message.subject + '\n' + body;
    const fields: Record<string, string> = {};
    if (parser === 'leads') {
      const contact = extractContact('', body, message.from);
      Object.assign(fields, { Prospect: contact.name, Email: contact.email, Phone: contact.phone, Warning: contact.scam });
    } else {
      if (message.attachments) {
        try {
          const list = await sharedAttachments(state, account, address, message.id);
          const pdfs = list.attachments.filter(a => /\.pdf$/i.test(a.name) || /pdf/i.test(a.mime));
          if (list.note || pdfs.length > 4) fields.Review = 'Check attachments';
          for (const pdf of pdfs.slice(0, 4)) {
            if (!pdf.id || pdf.size > 15 * 1024 * 1024) { fields.Review = 'Check attachments'; continue; }
            try {
              const bytes = await sharedAttachmentBytes(state, account, address, message.id, pdf.id);
              const result = await extractText(bytes, 'application/pdf');
              if (result.status === 'done' && result.text.trim()) text += '\n' + result.text.slice(0, 100_000);
              else fields.Review = 'Check PDF';
            } catch { fields.Review = 'Check PDF'; }
          }
        } catch { fields.Review = 'Check attachments'; }
      }
      if (parser === 'insurance') Object.assign(fields, insuranceFields(text));
      else {
        fields.Invoice = text.match(/\binvoice\s*(?:number|no\.?|#|id)\s*:?\s*([\w.-]*\d[\w-]*)/i)?.[1] || '';
        fields['Amount due'] = text.match(/\b(?:balance due|amount due|total due)\s*:?\s*(\$?\s*\d[\d,]*\.\d{2})\b/i)?.[1] || '';
        fields['Due date'] = text.match(/\bdue date\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/i)?.[1] || '';
      }
    }
    job.done++;
    job.detail = fields.Review || fields.Coverage === 'Needs review' ? 'Review needed' : Object.values(fields).some(Boolean) ? 'Details found' : 'No matching fields';
    return Object.entries(fields).filter(([, value]) => value);
  });
}
