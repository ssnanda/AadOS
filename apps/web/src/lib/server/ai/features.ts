// AadOS AI features that can each use their own AJMCP assistant (Settings → AJMCP → Assistants).
// A feature without a link uses the default token from Settings → AI.
export const AI_FEATURES = [
  { id: 'assistant', label: 'Assistant chat' },
  { id: 'documents', label: 'Document questions' },
  { id: 'email', label: 'Email (summaries, insights, drafts, triage)' },
  { id: 'briefing', label: 'Briefing' },
  { id: 'digest', label: 'Focused AI (Aad dashboard)' },
  { id: 'messages', label: 'Messages' },
  { id: 'asana', label: 'Asana' }
] as const;
export type AiFeature = (typeof AI_FEATURES)[number]['id'];
export const isAiFeature = (v: unknown): v is AiFeature => AI_FEATURES.some((f) => f.id === v);
