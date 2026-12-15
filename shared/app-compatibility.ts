export function parseIosBuild(value: string): number[] | null {
  if (!/^\d+(?:\.\d+){0,2}$/.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function compareParsed(left: number[], right: number[]): number {
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Negative when `left` is the older build. */
export function compareIosBuilds(left: string, right: string): number {
  const parsedLeft = parseIosBuild(left);
  const parsedRight = parseIosBuild(right);
  if (!parsedLeft || !parsedRight) throw new Error(`Cannot compare iOS builds ${left} and ${right}`);
  return compareParsed(parsedLeft, parsedRight);
}

export function isIosBuildSupported(build: string | null, minimum: string | null): boolean {
  if (minimum === null || build === null) return true;
  const installed = parseIosBuild(build);
  const required = parseIosBuild(minimum);
  if (!installed || !required) return true;
  return compareParsed(installed, required) >= 0;
}
