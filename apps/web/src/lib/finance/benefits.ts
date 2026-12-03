// Employer benefits (Finance → Benefits tab). One JSON record in fin_settings ('benefits'): the year's elections,
// how each one is split between the two employers, uploaded insurance cards (Documents ids) and a checklist.
// The seed is the TD SYNNEX 2027 "Submit Elections Confirmation" (signed 11/13/2026); the Wells Fargo notes are
// reference figures from the WFC 2027 enrollment guide, not elections.

export const SPLITS = ['Undecided', 'TD SYNNEX', 'Wells Fargo', 'Both', 'None'] as const;
export type Split = (typeof SPLITS)[number];
export const CARD_KINDS = ['Medical', 'Pharmacy', 'Vision', 'Dental', 'HSA', 'FSA', 'Life', 'Disability', 'EAP', 'Legal', 'Voluntary', 'Other'] as const;

/** Dashboard tiles: each groups plan rows and the card kinds uploaded under it. */
export type Category = { id: string; label: string; icon: string; rows: string[]; cardKinds: string[] };
export const CATEGORIES: Category[] = [
  { id: 'medical', label: 'Health insurance', icon: '✚', rows: ['medical'], cardKinds: ['Medical', 'Pharmacy'] },
  { id: 'vision', label: 'Vision', icon: '◉', rows: ['vision'], cardKinds: ['Vision'] },
  { id: 'dental', label: 'Dental', icon: '◡', rows: ['dental'], cardKinds: ['Dental'] },
  { id: 'hsa', label: 'HSA', icon: '$', rows: ['hsa'], cardKinds: ['HSA'] },
  { id: 'fsa', label: 'FSAs', icon: '¤', rows: ['lpfsa', 'dcfsa', 'hcfsa'], cardKinds: ['FSA'] },
  { id: 'life', label: 'Life & AD&D', icon: '♥', rows: ['suplife', 'spouselife', 'childlife', 'basiclife', 'add'], cardKinds: ['Life'] },
  { id: 'disability', label: 'Disability', icon: '⛨', rows: ['std', 'ltd'], cardKinds: ['Disability'] },
  { id: 'eap', label: 'EAP (LEAP)', icon: '☏', rows: ['leap'], cardKinds: ['EAP'] },
  { id: 'legal', label: 'Legal plan', icon: '§', rows: ['legal'], cardKinds: ['Legal'] },
  { id: 'voluntary', label: 'Voluntary', icon: '☂', rows: ['accident', 'hospital', 'critical', 'idprotect'], cardKinds: ['Voluntary', 'Other'] }
];
/** Provider contacts and a plain-language guide per tile. Seeded from the enrollment papers; the family edits it. */
export type Provider = { name: string; phone: string; website: string; groupNo: string; memberId: string; covers: string; howTo: string };
const P = (name: string, website: string, covers: string, howTo: string): Provider => ({ name, phone: '', website, groupNo: '', memberId: '', covers, howTo });

export type BenefitRow = {
  id: string; status: 'elected' | 'waived'; plan: string; carrier: string; coverage: string; covered: string;
  employeeCost: number | null; employerCost: number | null; split: Split; notes: string; wfc: string;
};
export type BenefitCard = { id: string; docId: string; filename: string; kind: string; person: string; addedAt: string };
export type CheckItem = { id: string; text: string; done: boolean; doneAt: string | null };
export type Beneficiary = { plan: string; people: string };
export type Benefits = {
  year: number; employer: string; signedOn: string; statementTotal: number | null; offsetCredit: number | null;
  rows: BenefitRow[]; cards: BenefitCard[]; checklist: CheckItem[]; beneficiaries: Beneficiary[];
  providers: Record<string, Provider>;
};

const FAMILY = 'Sandip, Manpreet, Aad, Anad, Jasna';
const KIDS = 'Aad, Anad, Jasna';
const r = (id: string, status: BenefitRow['status'], plan: string, carrier: string, coverage: string, covered: string, employeeCost: number | null, employerCost: number | null, split: Split, wfc = '', notes = ''): BenefitRow =>
  ({ id, status, plan, carrier, coverage, covered, employeeCost, employerCost, split, notes, wfc });
const c = (id: string, text: string): CheckItem => ({ id, text, done: false, doneAt: null });

export const BENEFITS_2027: Benefits = {
  year: 2027, employer: 'TD SYNNEX', signedOn: '2026-11-13', statementTotal: 651.3, offsetCredit: 11.54,
  rows: [
    r('medical', 'elected', 'Medical: HDHP High Deductible', 'Anthem BCBS (AmeriBen)', 'Employee + Family · ded $6,500 / OOP $13,000 (non-embedded)', FAMILY, 137.53, 867.52, 'Undecided',
      'WFC HSA Plan: family ded $6,200 / OOP $10,400, 20% coins. Copay Plan with HRA: family ded $1,900 Tier 1.', 'Offset credit $11.54 biweekly. Coverage began 01/01/2025.'),
    r('vision', 'elected', 'Vision', 'VSP', 'Employee + Family · $10 exam, $150 frames (every other year)', FAMILY, 4.79, 5.82, 'Undecided', 'WFC VSP: $10 exam, $175 frames every year.'),
    r('hsa', 'elected', 'Health Savings Account', 'Fidelity', '$8,500/yr + $500 employer = $9,000 family IRS limit', 'Family', 326.92, 19.23, 'TD SYNNEX',
      'Family HSA limit is per household: no WFC HSA or full-purpose Health FSA on top of this.'),
    r('lpfsa', 'elected', 'Limited Purpose FSA (dental/vision)', 'Voya', '$1,000/yr', 'Family', 38.46, null, 'Undecided', 'WFC Limited Dental/Vision FSA: up to $3,400 (separate per-employee limit).'),
    r('dcfsa', 'elected', 'Dependent Care FSA (HCE)', 'Voya', '$2,000/yr', KIDS, 76.92, null, 'Undecided', 'WFC Day Care FSA: up to $5,000 for HCEs. The household limit applies across both employers.'),
    r('suplife', 'elected', 'Supplemental Employee Life', 'Prudential', '$1,025,000 · $600,000 until EOI approved', 'Sandip', 75.69, null, 'TD SYNNEX', 'WFC Optional Term Life: 1–10× covered pay, up to $3M.'),
    r('spouselife', 'elected', 'Supplemental Spouse Life', 'Prudential', '$500,000', 'Manpreet', 36.92, null, 'Undecided', 'WFC Spouse/Partner life: up to $250,000.', 'Guaranteed issue is $50,000: EOI likely needed.'),
    r('childlife', 'elected', 'Supplemental Child Life', 'Prudential', '$10,000 per child', KIDS, 0.23, null, 'Undecided', 'WFC Dependent Term Life: $20,000 per child.'),
    r('basiclife', 'elected', 'Basic Life', 'Prudential', '1× salary · $130,832', 'Sandip', null, 1.81, 'TD SYNNEX'),
    r('add', 'elected', 'AD&D', 'Prudential', '1× salary · $130,832', 'Sandip', null, 0.6, 'TD SYNNEX', 'WFC AD&D: optional, family coverage available.'),
    r('std', 'elected', 'Short Term Disability', 'Prudential', '60% of salary · $1,509.60/week', 'Sandip', null, 14.01, 'TD SYNNEX'),
    r('ltd', 'elected', 'Long Term Disability', 'Prudential', '60% of salary · $6,541.60/month', 'Sandip', null, 3.53, 'TD SYNNEX'),
    r('leap', 'elected', 'Life Empowerment Assistance (EAP)', 'Workplace Options', 'Included', 'Family', null, 0.57, 'TD SYNNEX'),
    r('dental', 'waived', 'Dental', 'Delta Dental', 'Waived', '', null, null, 'Undecided', 'WFC Delta Dental Standard ($1,500 max) or Enhanced ($2,000 max).'),
    r('hcfsa', 'waived', 'Healthcare FSA', 'Voya', 'Waived (not allowed with HSA)', '', null, null, 'None'),
    r('accident', 'waived', 'Voluntary Accident', 'MetLife', 'Waived', '', null, null, 'Undecided', 'WFC Optional Accident Insurance.'),
    r('hospital', 'waived', 'Voluntary Hospital Indemnity', 'MetLife', 'Waived', '', null, null, 'None'),
    r('critical', 'waived', 'Voluntary Critical Illness', 'MetLife', 'Waived', '', null, null, 'Undecided', 'WFC Basic Critical Illness is automatic ($5,000/illness); optional up to $15,000.'),
    r('legal', 'waived', 'Legal Services Plan', 'ARAG (through Wells Fargo)', 'Enrolled through Wells Fargo · MetLife legal waived at TD SYNNEX', 'Family', null, null, 'Wells Fargo', 'WFC Legal Services Plan (ARAG).'),
    r('idprotect', 'waived', 'Identity Protection', 'MetLife (Aura)', 'Waived', '', null, null, 'None')
  ],
  cards: [],
  providers: {
    medical: P('Anthem Blue Cross Blue Shield (claims: AmeriBen) · SmithRx (pharmacy)', 'https://www.anthem.com',
      `High-deductible plan with HSA, Employee + Family.
Family deductible $6,500, out-of-pocket max $13,000 (non-embedded: the family deductible is met as a whole).
In-network preventive care is covered before the deductible.
Prescriptions go through SmithRx.`,
      `Show the Anthem card at visits and the SmithRx card at the pharmacy.
Use in-network doctors (Anthem provider finder).
Check the AmeriBen EOB before paying a bill, then pay from the Fidelity HSA.`),
    vision: P('VSP Vision Care', 'https://www.vsp.com',
      `Employee + Family. $10 exam; frames allowance $150 every other year.`,
      `Book with a VSP network doctor and give your name and date of birth (or member ID).
Out-of-network: pay, then submit the receipt to VSP. Dental/vision costs can come from the Limited Purpose FSA.`),
    dental: P('Delta Dental (waived at TD SYNNEX)', '',
      `Waived at TD SYNNEX. Wells Fargo offers Delta Dental Standard ($1,500 annual max) or Enhanced ($2,000).`,
      `Decide whether dental comes through Wells Fargo (see the checklist).
If so, use a Delta Dental network dentist; pay your share from the Limited Purpose FSA.`),
    hsa: P('Fidelity', 'https://www.netbenefits.com',
      `Qualified medical, dental, vision and prescription costs for the family.
2027: $8,500 from you + $500 employer = $9,000 family IRS limit. The balance rolls over and stays yours.`,
      `Pay with the Fidelity HSA debit card, or pay yourself and reimburse in NetBenefits.
Keep every receipt (Documents › Benefits). No Wells Fargo HSA or full Health FSA on top of this.`),
    fsa: P('Voya', '',
      `Limited Purpose FSA $1,000: dental and vision only (works with the HSA).
Dependent Care FSA $2,000: day care and after-school care for kids under 13 while you both work.
Healthcare FSA waived (not allowed with an HSA).`,
      `Submit claims to Voya with an itemized receipt or provider statement.
Check the plan year deadline: unused money can be lost.
Keep both employers' Dependent Care elections within the household limit.`),
    life: P('Prudential', 'https://www.prudential.com',
      `Supplemental employee life $1,025,000 ($600,000 until EOI is approved).
Spouse life $500,000. Child life $10,000 per child.
Employer-paid Basic Life and AD&D: 1× salary ($130,832) each.`,
      `Finish the Prudential EOI in Workday (see checklist).
Keep beneficiaries current (below). A claim is filed by the beneficiary with Prudential.`),
    disability: P('Prudential', 'https://www.prudential.com',
      `Employer-paid. Short Term Disability: 60% of salary ($1,509.60/week).
Long Term Disability: 60% of salary ($6,541.60/month).`,
      `Tell HR and Prudential as soon as you know about leave (surgery, illness, birth).
A waiting period applies before payments start; check the plan summary.`),
    eap: P('Workplace Options (LEAP)', '',
      `Employer-paid Life Empowerment Assistance Program for the household:
confidential counseling plus referrals for legal, financial, child-care and elder-care questions.`,
      `Call Workplace Options using the number on the TD SYNNEX benefits site or Workday.
Free and confidential; usable before or alongside the health plan.`),
    legal: P('ARAG Legal Services Plan (through Wells Fargo)', 'https://www.araglegal.com',
      `Legal plan through Wells Fargo (ARAG); the MetLife legal plan at TD SYNNEX is waived.
Typical coverage: wills and estate documents, real estate, family, consumer and traffic matters (confirm in the ARAG plan summary).`,
      `Call ARAG or use its site to find a network attorney; give the Wells Fargo group number and member ID.
Covered matters with a network attorney have no attorney fee. Upload the ARAG ID card here.`),
    voluntary: P('MetLife (waived at TD SYNNEX)', '',
      `Accident, hospital indemnity, critical illness and ID protection are waived at TD SYNNEX.
Wells Fargo: Basic Critical Illness is automatic ($5,000 per illness), optional up to $15,000; optional accident insurance.`,
      `These pay cash after a covered event. File a claim with the carrier within its deadline, with the medical records it asks for.`)
  },
  checklist: [
    c('eoi-self', 'Complete Prudential EOI for $1,025,000 supplemental life (Workday To Do; $600,000 until approved)'),
    c('eoi-spouse', 'Check whether spouse life $500,000 needs EOI (guaranteed issue $50,000)'),
    c('hsa-open', 'Confirm the Fidelity HSA is open and the $500 employer deposit arrived'),
    c('hsa-wfc', 'Confirm no Wells Fargo HSA or full-purpose Health FSA contributions in 2027'),
    c('dcfsa-limit', 'Keep combined Dependent Care FSA elections within the household limit'),
    c('dental', 'Decide where dental coverage comes from (waived at TD SYNNEX)'),
    c('card-medical', 'Upload Anthem medical cards'),
    c('card-vision', 'Upload VSP vision cards'),
    c('card-rx', 'Upload SmithRx pharmacy card'),
    c('statement', 'Save the 2027 benefits statement to Documents')
  ],
  beneficiaries: [
    { plan: 'Supplemental Employee Life', people: 'Manpreet, Anad, Jasna, Aad · 25% each (primary)' },
    { plan: 'AD&D', people: 'Jasna, Anad, Manpreet, Aad · 25% each (primary)' },
    { plan: 'Basic Life', people: 'Manpreet, Jasna, Anad, Aad · 25% each (primary)' }
  ]
};

// ---- server-side cleanup of a saved record (the page sends the whole object back) ----
const str = (v: unknown, max = 300) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const id = (v: unknown) => str(v, 40).replace(/[^A-Za-z0-9_-]/g, '') || Math.random().toString(36).slice(2, 10);
const UUID = /^[0-9a-f-]{36}$/;
const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);

export function normalizeBenefits(raw: any): Benefits {
  const b = raw && typeof raw === 'object' ? raw : {};
  return {
    year: Number.isInteger(b.year) ? b.year : BENEFITS_2027.year, employer: str(b.employer, 80), signedOn: str(b.signedOn, 10),
    statementTotal: num(b.statementTotal), offsetCredit: num(b.offsetCredit),
    rows: list(b.rows, 80).map((x: any) => (!b.providers && x?.id === 'legal' ? BENEFITS_2027.rows.find((y) => y.id === 'legal') : x)).map((x: any) => ({
      id: id(x?.id), status: x?.status === 'waived' ? 'waived' : 'elected', plan: str(x?.plan, 120), carrier: str(x?.carrier, 120), coverage: str(x?.coverage), covered: str(x?.covered, 200),
      employeeCost: num(x?.employeeCost), employerCost: num(x?.employerCost), split: SPLITS.includes(x?.split) ? x.split : 'Undecided', notes: str(x?.notes, 1000), wfc: str(x?.wfc, 500)
    })),
    cards: list(b.cards, 80).filter((x: any) => UUID.test(str(x?.docId, 36))).map((x: any) => ({ id: id(x?.id), docId: str(x?.docId, 36), filename: str(x?.filename, 200), kind: str(x?.kind, 40), person: str(x?.person, 80), addedAt: str(x?.addedAt, 30) })),
    checklist: list(b.checklist, 150).map((x: any) => ({ id: id(x?.id), text: str(x?.text, 300), done: x?.done === true, doneAt: x?.done === true ? str(x?.doneAt, 30) || null : null })).filter((x) => x.text),
    beneficiaries: list(b.beneficiaries, 20).map((x: any) => ({ plan: str(x?.plan, 120), people: str(x?.people, 300) })),
    // Records saved before providers existed get the seed; unknown category ids are dropped.
    providers: Object.fromEntries(CATEGORIES.map(({ id: k }) => {
      const x = b.providers?.[k] ?? BENEFITS_2027.providers[k] ?? {}, web = str(x.website, 200);
      return [k, { name: str(x.name, 200), phone: str(x.phone, 40), website: /^https?:\/\//.test(web) ? web : '', groupNo: str(x.groupNo, 60), memberId: str(x.memberId, 60), covers: str(x.covers, 3000), howTo: str(x.howTo, 3000) }];
    }))
  };
}
