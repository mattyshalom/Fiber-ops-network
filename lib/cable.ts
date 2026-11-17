/**
 * Buffer-tube numbering for cable strands.
 *
 * Strands are assigned to tubes in blocks: with S strands and T tubes, each
 * tube holds ceil(S / T) consecutive cores. Tube numbers are 1-based, matching
 * the way field teams label loose-tube cables.
 */
export function tubeNumberForStrand(strandNumber: number, strandCount: number, tubeCount: number): number {
  if (!Number.isInteger(strandNumber) || strandNumber < 1 || strandNumber > strandCount) {
    throw new RangeError(`Strand number must be between 1 and ${strandCount}.`);
  }
  if (!Number.isInteger(tubeCount) || tubeCount < 1 || tubeCount > strandCount) {
    throw new RangeError(`Tube count must be between 1 and ${strandCount}.`);
  }
  const coresPerTube = Math.ceil(strandCount / tubeCount);
  return Math.floor((strandNumber - 1) / coresPerTube) + 1;
}

/** Tube number for every strand in a cable, keyed by 1-based strand number. */
export function tubeAssignments(strandCount: number, tubeCount: number | null | undefined): Map<number, number> {
  const assignments = new Map<number, number>();
  if (!tubeCount) return assignments;
  for (let number = 1; number <= strandCount; number += 1) {
    assignments.set(number, tubeNumberForStrand(number, strandCount, tubeCount));
  }
  return assignments;
}
