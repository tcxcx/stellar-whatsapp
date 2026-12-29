export const scenes = {
  draft: { duration: 4600, bubbles: [], next: 'hello' },
  hello: { duration: 940, bubbles: ['greeting'], next: 'thinking' },
  thinking: { duration: 820, bubbles: ['greeting', 'typing'], next: 'question' },
  question: { duration: 2450, bubbles: ['greeting', 'question'], next: 'request' },
  request: { duration: 1350, bubbles: ['question', 'request'], next: 'checking' },
  checking: { duration: 820, bubbles: ['request', 'typing'], next: 'review' },
  review: { duration: 5800, bubbles: ['request', 'review'], next: 'draft' },
  receipt: { duration: 4600, bubbles: ['receipt'], next: 'draft' },
} as const;

export type Scene = keyof typeof scenes;

export function advance(scene: Scene, event: 'timer' | 'press' | 'manual'): Scene {
  if (event === 'timer') return scenes[scene].next;
  if (scene === 'review') return 'receipt';
  if (scene === 'receipt') return 'draft';
  if (scene === 'draft' && event === 'press') return 'hello';
  if (scene === 'question' && event === 'press') return 'request';
  return scene === 'draft' || scene === 'hello' || scene === 'thinking' ? 'question' : 'review';
}
