/** Shared gameplay constants. Everything the simulation depends on lives here. */

/** Height of the flight centreline above the ground path. */
export const FLY = 5;
/** Half-width of the main racing corridor. This NEVER changes with garden evolution. */
export const HALF_W = 10;
/** Vertical envelope, relative to the flight centreline. */
export const ALT_MIN = -3.6;
export const ALT_MAX = 7.5;

export const LAPS = 2;
export const CHECKPOINTS = 8;
/** Distance behind the start line where the bee waits for GO. */
export const START_BACK = 14;

/** The garden's memory resolution: the lap is cut into this many slices. */
export const N_BINS = 128;
/** Render/cull sectors along the lap. */
export const SECTORS = 16;

export const NECTAR_MAX = 100;
export const NECTAR_ORB = 12;
export const NECTAR_START = 34;
export const BOOST_COST = 34;
export const BOOST_TIME = 1.25;
export const NECTAR_RESPAWN = 5;

/** Brushes needed before the Lily Gate opens. */
export const GATE_NEED = 3;
/** Max brushes counted per race (one per lap). */
export const GATE_PER_RACE = 2;

export const SIM_DT = 1 / 120;
export const GHOST_HZ = 30;
export const GHOST_STRIDE = 8;
export const MAX_GHOSTS = 5;

export const ROOT = 0;
export const LILY = 1;

/** Direction *towards* the sun (normalised in code). */
export const SUN = { x: 0.48, y: 0.62, z: 0.38 };

export const GHOST_COLORS = [0x5ee6ff, 0xff7ad9, 0xa6ff6b, 0xffb347, 0xb69cff];
export const GHOST_NAMES = ['Azure', 'Rose', 'Lime', 'Amber', 'Violet'];

export type Mode = 'echo' | 'pure';
