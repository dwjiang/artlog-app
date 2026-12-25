/** Plain-text order: right for IDs and ISO dates, and far cheaper on the phone than `localeCompare`. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
