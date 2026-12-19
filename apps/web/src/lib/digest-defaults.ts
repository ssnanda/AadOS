// Shared by the server (weekly review) and the Settings form placeholder.
export const DEFAULT_FOCUS = 'Aad is in 5th grade at Corvian. Keep only items for 5th grade (his grade, class, teachers and team) and items for all families / the whole school. Ignore anything only for elementary (K–4), high school, other grades, or other classes\' lists.';

/** How far back the AI reads a focused folder (days). Older results stay in History. */
export const READ_WINDOWS = [7, 14, 30, 60, 90, 180];
export const DEFAULT_READ_DAYS = 30;

/** How long an action item stays in the report after its due date. */
export const PAST_DUE_DAYS = 30;
/** An action whose day is over: listed apart, and no longer urgent. Money still owed stays with the open items. */
export const pastDue = (i: { kind: string; due: string; amountDue?: number }, today: string) => i.kind === 'action' && Boolean(i.due) && i.due < today && !i.amountDue;
