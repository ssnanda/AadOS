/**
 * Link to the Emails page searching for this subject (its first 60 characters).
 * Cutting a string can split an emoji in two, and encodeURIComponent throws "URI malformed" on the half that is left,
 * which took the whole dashboard down (2026-12-18): drop any unpaired half first.
 */
export const emailSearchHref = (subject = '') => `/emails?view=all&q=${encodeURIComponent(subject.slice(0, 60).replace(/\p{Surrogate}/gu, ''))}`;
