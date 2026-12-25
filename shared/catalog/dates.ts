// An abbreviated range endpoint belongs to the first matching year at or after its start.
export function expandYearEnd(first: string, last: string): number {
  if (!last) return Number(first);
  let end = Number(first.slice(0, first.length - last.length) + last);
  if (last.length < first.length && end < Number(first)) end += 10 ** last.length;
  return end;
}

// "1840s" lasts through 1849. "1800s" usually names the whole century, so it lasts through 1899, unless a year
// quoted with it shows that it means the decade: "1890s–1900s" lasts through 1909.
export function expandPluralYear(year: number, quotedYears: number[]): number {
  if (year % 10 !== 0) return year;
  return year + (quotedYears.every((quoted) => quoted % 100 === 0) ? 99 : 9);
}
