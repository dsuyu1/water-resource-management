/** Deterministic pseudo-random helpers — every generated figure in the demo is
 *  reproducible from a string seed, so the dashboard looks identical on reload. */

export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** RNG seeded directly from a string. */
export function rng(seed: string) {
  return mulberry32(hashSeed(seed));
}

/** Stable 0–1 value for a key — no generator state to thread around. */
export function noise(key: string): number {
  return (hashSeed(key) % 100000) / 100000;
}

export function pick<T>(r: () => number, arr: readonly T[]): T {
  return arr[Math.min(arr.length - 1, Math.floor(r() * arr.length))];
}
