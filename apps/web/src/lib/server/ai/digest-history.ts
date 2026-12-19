// History of a "Weekly review" view: every reviewed email's items grouped by topic (a field trip, a class, a fee), so a
// topic shows all of its emails, dates, amounts and receipts, also from earlier school years. Built in code from the
// stored reviews, no AI call. Pure; unit-testable.
import type { DigestState, ReviewItem } from './weekly-digest.ts';
import { emailSearchHref } from '../../email-link.ts';

export type HistoryEmail = { key: string; subject: string; sender: string; receivedAt: string; href: string; toChild: boolean; attachments: string[]; items: ReviewItem[] };
export type TopicStatus = 'due' | 'upcoming' | 'paid' | 'past';
export type Topic = {
  id: string; name: string; status: TopicStatus; years: string[]; last: string;
  /** Next dated item from today on. */
  next: { due: string; title: string } | null;
  /** The newest amount asked for that no later payment covers; 0 = none. */
  owed: number; owedBy: string;
  paid: number; payments: { amount: number; date: string; receipt: string; key: string }[];
  emails: HistoryEmail[];
};

const MAX_OWED_DAYS = 60;
const days = (a: string, b: string) => Math.round((Date.parse(`${a.slice(0, 10)}T00:00:00Z`) - Date.parse(`${b.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
export const topicId = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\b(19|20)\d\d\b/g, ' ').replace(/\s+/g, ' ').trim();
/** School year of a day: August to July ("2026–27"). */
export const schoolYear = (iso: string) => { const y = Number(iso.slice(0, 4)), start = Number(iso.slice(5, 7)) >= 8 ? y : y - 1; return `${start}–${String((start + 1) % 100).padStart(2, '0')}`; };

/** Topic names already in use, most recent first: given to the AI so the same thing keeps one name. */
export function knownTopics(reviews: DigestState['reviews'], max = 40): string[] {
  const seen = new Map<string, string>();
  for (const r of Object.values(reviews).filter((x) => x.email).sort((a, b) => b.email!.receivedAt.localeCompare(a.email!.receivedAt)))
    for (const i of r.items) if (i.topic && !seen.has(topicId(i.topic))) seen.set(topicId(i.topic), i.topic);
  return [...seen.values()].slice(0, max);
}

export function buildTopics(reviews: DigestState['reviews'], today: string): Topic[] {
  const groups = new Map<string, { name: string; emails: HistoryEmail[] }>();
  // Oldest first, so the newest spelling of a topic names it.
  const list = Object.entries(reviews).filter(([, r]) => r.email && !r.error && r.relevant !== 'no').sort((a, b) => a[1].email!.receivedAt.localeCompare(b[1].email!.receivedAt));
  for (const [key, r] of list) {
    const { subject, sender, receivedAt, toChild } = r.email!;
    for (const item of r.items) {
      const name = item.topic || 'Other', id = topicId(name) || 'other';
      const g = groups.get(id) || { name, emails: [] };
      groups.set(id, g);
      g.name = name;
      let e = g.emails.find((x) => x.key === key);
      if (!e) g.emails.push((e = { key, subject, sender, receivedAt, toChild, attachments: r.attachments, href: emailSearchHref(subject), items: [] }));
      e.items.push(item);
    }
  }
  return [...groups].map(([id, g]): Topic => {
    const rows = g.emails.flatMap((e) => e.items.map((item) => ({ e, item })));
    const payments: Topic['payments'] = [];
    for (const { e, item } of rows) {
      if (!item.amountPaid) continue;
      const date = item.paidDate || e.receivedAt.slice(0, 10), receipt = item.receipt || '';
      // A receipt and a "thank you" for the same money count once.
      const same = payments.find((p) => p.amount === item.amountPaid && (p.receipt && receipt ? p.receipt === receipt : Math.abs(days(p.date, date)) <= 7));
      if (same) { same.receipt ||= receipt; continue; }
      payments.push({ amount: item.amountPaid, date, receipt, key: e.key });
    }
    // "Other" mixes unrelated things: amounts there say nothing about each other.
    const ask = id === 'other' ? undefined : rows.filter((x) => x.item.amountDue).pop();
    let owed = 0, owedBy = '', covered = false;
    if (ask) {
      const amount = ask.item.amountDue!, first = rows.find((x) => x.item.amountDue === amount && days(ask.e.receivedAt, x.e.receivedAt) <= 120)!.e.receivedAt.slice(0, 10);
      covered = payments.filter((p) => p.date >= first).reduce((n, p) => n + p.amount, 0) >= amount - 0.005;
      const by = ask.item.due || '';
      if (!covered && days(today, by || ask.e.receivedAt) <= MAX_OWED_DAYS) { owed = amount; owedBy = by; }
    }
    const next = rows.filter((x) => x.item.due && x.item.due >= today).sort((a, b) => a.item.due.localeCompare(b.item.due))[0];
    const emails = [...g.emails].reverse();
    return {
      id, name: g.name, status: owed ? 'due' : next ? 'upcoming' : covered ? 'paid' : 'past',
      years: [...new Set(emails.map((e) => schoolYear(e.receivedAt)))], last: emails[0].receivedAt,
      next: next ? { due: next.item.due, title: next.item.title } : null,
      owed, owedBy, paid: payments.reduce((n, p) => n + p.amount, 0), payments, emails
    };
  }).sort((a, b) => b.last.localeCompare(a.last));
}

/** A payment action whose money a later email confirms. */
export const isPaid = (item: ReviewItem, topics: Map<string, Topic>) => {
  const t = item.amountDue && item.topic ? topics.get(topicId(item.topic)) : undefined;
  return Boolean(t && t.id !== 'other' && !t.owed && t.payments.some((p) => p.amount >= item.amountDue! - 0.005));
};
