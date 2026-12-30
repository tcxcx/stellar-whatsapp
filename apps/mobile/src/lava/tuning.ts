/**
 * Every number behind how the lava reads the sensors. They were chosen against synthetic readings,
 * not real phones. Record a trace on the tuning screen, then change them here.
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
  /** Seconds of smoothing before the springs, which hides Bluetooth's coarse steps. */
  smoothing: 0.08,
  /** cm/s that makes a push or a yank land at full strength. */
  gestureFull: 45,
  /** Points per second a gesture throws the tip. The base barely feels it. */
  throw: 1500,
  /** Points per second squared the lava is pushed for each m/s² the phone moves. */
  weight: 520,
  /** m/s². A knock harder than this moves the lava no further. */
  shoveMax: 9,
  ticks: { steps: [0.3, 0.55, 0.8], hysteresis: 0.1, gapMs: 180 },
} as const;
