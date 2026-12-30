import { z } from 'zod';

export const beacon = z.string().regex(/^[0-9a-f]{24}$/);
/** Shown on one phone and picked on the other. It proves which phone is in front of you. */
export const number = z.number().int().min(100).max(999);
/** The server's clock. Phones measure every deadline against it, because their own can be wrong. */
export const now = z.iso.datetime();
/**
 * The moment confirmed money leaves one phone and lands on the other. It is a little ahead of the
 * confirmation and the same for both, so two screens can show one movement. Null until confirmed.
 */
export const letGoAt = z.iso.datetime().nullable();
