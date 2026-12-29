/**
 * Every number behind the drop's feel. They were chosen against synthetic readings, not real
 * phones. Record a trace on the tuning screen, then change them here.
 */
export const FEEL = {
  /** µT. Below `from` a reading is drift. Above `to` it counts in full. */
  field: { from: 5, to: 12 },
  /** Points of 1-sigma spread. Below `sure` the position leads, above `lost` the bearing does. */
  spread: { sure: 40, lost: 160 },
  /** Points between the drop and the magnet. Any closer and the direction is meaningless. */
  overhead: { from: 20, to: 90 },
  /** cm/s that adds the whole overshoot. */
  approach: { full: 40, overshoot: 0.18 },
  /** Seconds of smoothing before the spring. */
  smoothing: 0.08,
  spring: { frequency: 10, damping: 0.72 },
  wobble: { frequency: 17, damping: 0.14, kick: 15 },
  recoil: { kick: 14, rebound: 0.9 },
  /** cm/s that makes a push or a yank land at full strength. */
  gestureFull: 45,
  /** Points of travel for a full lean. */
  travel: { drop: 14, neck: 40, approvalDrop: 34, approvalNeck: 62 },
  ticks: { steps: [0.3, 0.55, 0.8], hysteresis: 0.1, gapMs: 180 },
} as const;
