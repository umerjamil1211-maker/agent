/** MacWill Publishers service catalogue (macwillpublishers.com). */
export const SERVICES = {
  research_publishing: 'Research publishing support',
  book_publishing: 'Book publishing',
  translation: 'Translation',
  writing_editing: 'Writing & editing',
  journal_selection: 'Journal selection',
  scientific_editing: 'Scientific editing',
  article_promotion: 'Article promotion',
  post_publication_support: 'Post-publication support',
} as const;

export type ServiceKey = keyof typeof SERVICES;
export const SERVICE_KEYS = Object.keys(SERVICES) as [ServiceKey, ...ServiceKey[]];

/** Default discovery topics: the fields MacWill's editing and publishing services serve most. */
export const DEFAULT_TOPICS = [
  'clinical medicine',
  'public health',
  'pharmacology',
  'biotechnology',
  'agricultural science',
  'environmental science',
  'materials engineering',
  'computer science',
  'education research',
  'social sciences',
];

/** Countries where English is the majority first language. Everything else suggests editing/translation. */
export const NATIVE_ENGLISH_COUNTRIES = new Set(['US', 'GB', 'IE', 'AU', 'NZ', 'CA']);
