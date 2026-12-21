import { randomInt } from 'node:crypto';
import type { PaperSlip } from './types.js';

/**
 * Unbiased Fisher-Yates shuffle using crypto.randomInt.
 */
export function fisherYatesShuffle<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Assigns each participant in `participantIds` a unique slip from `slips`
 * such that `slip.authorId !== participantId`.
 * Guarantees a valid bijection whenever one exists (e.g. N >= 2 with 1 slip per person).
 */
export function assignWithoutSelfDraw(
  participantIds: string[],
  slips: PaperSlip[]
): Map<string, PaperSlip> {
  if (participantIds.length !== slips.length) {
    throw new Error('Participant count must match slip count for derangement assignment.');
  }
  const n = participantIds.length;
  if (n === 0) return new Map();
  if (n === 1) {
    if (slips[0].authorId === participantIds[0]) {
      throw new Error('Cannot create a derangement with only 1 participant.');
    }
    return new Map([[participantIds[0], slips[0]]]);
  }

  // Fast path: random rejection sampling
  for (let attempt = 0; attempt < 64; attempt++) {
    const shuffled = fisherYatesShuffle(slips);
    let valid = true;
    for (let i = 0; i < n; i++) {
      if (shuffled[i].authorId === participantIds[i]) {
        valid = false;
        break;
      }
    }
    if (valid) {
      const map = new Map<string, PaperSlip>();
      for (let i = 0; i < n; i++) {
        map.set(participantIds[i], shuffled[i]);
      }
      return map;
    }
  }

  // Guaranteed fallback: randomized backtracking
  const shuffledSlips = fisherYatesShuffle(slips);
  const used = new Array<boolean>(n).fill(false);
  const result = new Array<PaperSlip>(n);

  function backtrack(idx: number): boolean {
    if (idx === n) return true;
    const pid = participantIds[idx];
    for (let j = 0; j < n; j++) {
      if (!used[j] && shuffledSlips[j].authorId !== pid) {
        used[j] = true;
        result[idx] = shuffledSlips[j];
        if (backtrack(idx + 1)) return true;
        used[j] = false;
      }
    }
    return false;
  }

  if (!backtrack(0)) {
    throw new Error('No valid non-self-draw assignment exists for the given slips.');
  }

  const map = new Map<string, PaperSlip>();
  for (let i = 0; i < n; i++) {
    map.set(participantIds[i], result[i]);
  }
  return map;
}
