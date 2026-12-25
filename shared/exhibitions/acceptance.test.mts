import assert from "node:assert/strict";
import { test } from "node:test";

import { validateExhibitions, type ExhibitionCandidate, type ExhibitionMuseum } from "./acceptance.ts";

const museum: ExhibitionMuseum = {
  museumId: "test-museum",
  name: "Example Art Museum",
  timeZone: "America/Los_Angeles",
  sourceUrls: ["https://museum.example/exhibitions"],
};

function validate(
  changes: Partial<ExhibitionCandidate> = {},
  options: { text?: string; asOfDate?: string; museum?: ExhibitionMuseum } = {},
) {
  const candidate: ExhibitionCandidate = {
    title: "A View of the Bay",
    url: "https://museum.example/exhibitions/bay",
    startDate: "2026-09-12",
    endDate: "2027-01-03",
    dateText: "September 12, 2026 – January 3, 2027",
    titleEvidence: "A View of the Bay",
    venueEvidence: "Example Art Museum",
    dateEvidence: "September 12, 2026 – January 3, 2027",
    kind: "temporary_exhibition",
    venueMatch: true,
    datePrecision: "day",
    ...changes,
  };
  candidate.dateEvidence = `${candidate.titleEvidence}\n${candidate.dateEvidence}`;
  if (candidate.intervals) {
    candidate.intervals = candidate.intervals.map((interval) => ({
      ...interval,
      dateEvidence: `${candidate.titleEvidence}\n${interval.dateEvidence}`,
    }));
  }
  return validateExhibitions({
    museum: options.museum ?? museum,
    pages: [
      {
        url: candidate.url,
        checkedAt: 1791579600000,
        text:
          options.text
          ?? `Example Art Museum\nA View of the Bay\n${candidate.dateText}\n${candidate.dateEvidence}\n${candidate.intervals?.map((interval) => interval.dateEvidence).join("\n") ?? ""}`,
        sha256: "a".repeat(64),
      },
    ],
    candidates: [candidate],
    asOfDate: options.asOfDate ?? "2026-10-09",
  });
}

await test("accepts exact official dates and preserves capture provenance", () => {
  const result = validate();
  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.accepted[0]?.museumId, museum.museumId);
  assert.equal(result.accepted[0]?.timeZone, museum.timeZone);
  assert.equal(result.accepted[0]?.checkedAt, 1791579600000);
  assert.equal(result.accepted[0]?.sourceSha256, "a".repeat(64));
});

await test("compares expiration using the provided museum calendar date, inclusively", () => {
  assert.equal(validate({}, { asOfDate: "2027-01-03" }).accepted.length, 1);
  assert.ok(validate({}, { asOfDate: "2027-01-04" }).rejected[0]?.reasons.includes("expired"));
});

await test("rejects a month-only range even if the extractor claims day precision", () => {
  const result = validate({
    startDate: "2026-09-01",
    endDate: "2027-01-31",
    dateText: "September 2026 – January 2027",
    dateEvidence: "September 2026 – January 2027",
  });
  assert.ok(result.rejected[0]?.reasons.includes("dates_not_supported"));
});

await test("rejects non-day precision and an unknown end", () => {
  assert.ok(validate({ datePrecision: "month" }).rejected[0]?.reasons.includes("unsupported_precision"));
  assert.ok(validate({ endDate: null }).rejected[0]?.reasons.includes("missing_end_date"));
});

await test("infers the previous year only from a joined range crossing new year", () => {
  assert.equal(
    validate({
      dateText: "September 12 – January 3, 2027",
      dateEvidence: "September 12 – January 3, 2027",
    }).accepted.length,
    1,
  );
});

await test("rejects dates with no explicit year", () => {
  assert.ok(
    validate({
      dateText: "September 12 – January 3",
      dateEvidence: "September 12 – January 3",
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("does not infer a year by partially matching an explicitly malformed end date", () => {
  for (const dateText of [
    "October 1, 2026 – November 3, 27",
    "October 1, 2026 – November 3, 20260",
    "October 1, 2026 – November 3/30/2026",
  ]) {
    assert.ok(
      validate({
        startDate: "2026-10-01",
        endDate: "2026-11-03",
        dateText,
        dateEvidence: dateText,
      }).rejected[0]?.reasons.includes("dates_not_supported"),
      dateText,
    );
  }
});

const paris: ExhibitionMuseum = { ...museum, timeZone: "Europe/Paris", country: "FR" };

await test("reads spaced numeric dates without swapping the museum-local day and month", () => {
  const dates = "17. 4. 2026 – 2. 1. 2028";
  const result = validate(
    { startDate: "2026-04-17", endDate: "2028-01-02", dateText: dates, dateEvidence: dates },
    { museum: { ...museum, timeZone: "Europe/Prague", country: "CZ" } },
  );
  assert.equal(result.accepted.length, 1);
  assert.deepEqual([result.accepted[0]?.startDate, result.accepted[0]?.endDate], ["2026-04-17", "2028-01-02"]);
});

await test("reads German dates whose printed day and month have no intervening space", () => {
  const dates = "24.Oktober 2026 bis zum 6.Juni 2027";
  assert.equal(
    validate(
      { startDate: "2026-10-24", endDate: "2027-06-06", dateText: dates, dateEvidence: dates },
      { museum: { ...museum, timeZone: "Europe/Berlin", country: "DE" } },
    ).accepted.length,
    1,
  );
});

await test("reads an exhibition's Slovenian opening and closing labels", () => {
  const dates = "Od: 18 jun 2026 Do: 28 feb 2027";
  assert.equal(
    validate(
      { startDate: "2026-06-18", endDate: "2027-02-28", dateText: dates, dateEvidence: dates },
      { museum: { ...museum, timeZone: "Europe/Ljubljana", country: "SI" } },
    ).accepted.length,
    1,
  );
});

await test("preserves a closure gap between German exhibition runs joined by und", () => {
  const dates = "26. September bis 18. Oktober 2026 und 14. November 2026 bis 21. Februar 2027";
  const result = validate({
    startDate: "2026-09-26",
    endDate: "2027-02-21",
    dateText: dates,
    dateEvidence: dates,
    intervals: [
      { startDate: "2026-09-26", endDate: "2026-10-18", dateEvidence: dates },
      { startDate: "2026-11-14", endDate: "2027-02-21", dateEvidence: dates },
    ],
  });
  assert.deepEqual(
    result.accepted.map(({ startDate, endDate }) => [startDate, endDate]),
    [
      ["2026-09-26", "2026-10-18"],
      ["2026-11-14", "2027-02-21"],
    ],
  );
  assert.ok(
    validate({
      startDate: "2026-09-26",
      endDate: "2027-02-21",
      dateText: dates,
      dateEvidence: dates,
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("accepts French, German, Italian, Spanish and Dutch day-first ranges", () => {
  for (const dateText of [
    "Du 15 octobre 2026 au 14 mars 2027",
    "du samedi 15 octobre au dimanche 14 mars 2027",
    "15 oct. 2026 – 14 mars 2027",
    "15. Oktober 2026 – 14. März 2027",
    "vom 15. Oktober 2026 bis 14. März 2027",
    "dal 15 ottobre 2026 al 14 marzo 2027",
    "del 15 de octubre de 2026 al 14 de marzo de 2027",
    "15 oktober 2026 t/m 14 maart 2027",
    "van 15 oktober 2026 tot 14 maart 2027",
  ]) {
    const result = validate(
      { startDate: "2026-10-15", endDate: "2027-03-14", dateText, dateEvidence: dateText },
      { museum: paris },
    );
    assert.equal(result.accepted.length, 1, dateText);
  }
});

await test("accepts Russian ranges and closing dates", () => {
  const moscow: ExhibitionMuseum = { ...museum, timeZone: "Europe/Moscow", country: "RU" };
  for (const [dateText, startDate, endDate] of [
    ["6 июня 2026 – 11 января 2027", "2026-06-06", "2027-01-11"],
    ["с 6 июня 2026 г. по 11 января 2027 г.", "2026-06-06", "2027-01-11"],
    ["с 6 по 11 мая 2027 года", "2027-05-06", "2027-05-11"],
    ["1 сентября 2026 – 31 мая 2027", "2026-09-01", "2027-05-31"],
    ["до 11 января 2027 г.", null, "2027-01-11"],
  ] as const) {
    const result = validate({ startDate, endDate, dateText, dateEvidence: dateText }, { museum: moscow });
    assert.equal(result.accepted.length, 1, dateText);
  }
});

await test("accepts Japanese and Chinese dates", () => {
  const tokyo: ExhibitionMuseum = { ...museum, timeZone: "Asia/Tokyo", country: "JP" };
  for (const [dateText, startDate, endDate] of [
    ["会期 2026年9月29日（火）～12月20日（日）", "2026-09-29", "2026-12-20"],
    ["2026年12月1日〜2027年1月10日", "2026-12-01", "2027-01-10"],
    ["2026年11月5日—2027年2月28日", "2026-11-05", "2027-02-28"],
  ] as const) {
    const result = validate({ startDate, endDate, dateText, dateEvidence: dateText }, { museum: tokyo });
    assert.equal(result.accepted.length, 1, dateText);
  }
});

await test("reads days that share a month and year printed once", () => {
  for (const dateText of ["Du 3 au 15 mars 2027", "3.–15. März 2027", "dal 3 al 15 marzo 2027", "1–15 March 2027"]) {
    const startDate = dateText.startsWith("1–") ? "2027-03-01" : "2027-03-03";
    const result = validate({ startDate, endDate: "2027-03-15", dateText, dateEvidence: dateText }, { museum: paris });
    assert.equal(result.accepted.length, 1, dateText);
  }
});

await test("reads opening and closing dates printed side by side only when both carry a year", () => {
  const dateText = "11 mars 2026 21 févr. 2027";
  assert.equal(
    validate({ startDate: "2026-03-11", endDate: "2027-02-21", dateText, dateEvidence: dateText }).accepted.length,
    1,
  );
  const yearless = "11 mars 21 févr. 2027";
  assert.ok(
    validate({
      startDate: "2026-03-11",
      endDate: "2027-02-21",
      dateText: yearless,
      dateEvidence: yearless,
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("reads a numeric range whose year is printed once, after its closing date", () => {
  const saoPaulo: ExhibitionMuseum = { ...museum, timeZone: "America/Sao_Paulo", country: "BR" };
  for (const [dateText, startDate, endDate, from] of [
    ["4.9-18.10.2026", "2026-09-04", "2026-10-18", saoPaulo],
    ["3.7 — 4.11.2026", "2026-07-03", "2026-11-04", saoPaulo],
    ["15.12.-10.01.2027", "2026-12-15", "2027-01-10", saoPaulo],
    ["9/4 - 10/18/2026", "2026-09-04", "2026-10-18", { ...museum, country: "US" }],
  ] as const) {
    const result = validate({ startDate, endDate, dateText, dateEvidence: dateText }, { museum: from });
    assert.equal(result.accepted.length, 1, dateText);
  }
  assert.ok(
    validate(
      { startDate: "2026-04-09", endDate: "2026-10-18", dateText: "4.9-18.10.2026", dateEvidence: "4.9-18.10.2026" },
      { museum: saoPaulo },
    ).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("does not read a complete opening date's suffix as another shared-year range", () => {
  for (const dateText of ["09/04/26 - 10/31/2026", "09.04.26 - 10.31.2026"]) {
    const result = validate({
      startDate: "2026-09-04",
      endDate: "2026-10-31",
      dateText,
      dateEvidence: dateText,
    });
    assert.equal(result.accepted.length, 1, dateText);
    assert.equal(result.rejected.length, 0, dateText);
  }
});

await test("reads numeric dates in the order the museum's country writes them", () => {
  const french = "Du 01.07.2026 au 10.01.2027";
  assert.equal(
    validate(
      { startDate: "2026-07-01", endDate: "2027-01-10", dateText: french, dateEvidence: french },
      { museum: paris },
    ).accepted.length,
    1,
  );
  assert.ok(
    validate(
      { startDate: "2026-01-07", endDate: "2027-10-01", dateText: french, dateEvidence: french },
      { museum: paris },
    ).rejected[0]?.reasons.includes("dates_not_supported"),
  );
  const american = "07.01.2026 - 01.10.2027";
  assert.equal(
    validate(
      { startDate: "2026-07-01", endDate: "2027-01-10", dateText: american, dateEvidence: american },
      { museum: { ...museum, country: "US" } },
    ).accepted.length,
    1,
  );
  const dayOver12 = "31/10/2026 - 15/01/2027";
  assert.equal(
    validate({ startDate: "2026-10-31", endDate: "2027-01-15", dateText: dayOver12, dateEvidence: dayOver12 }).accepted
      .length,
    1,
  );
});

await test("accepts closing dates stated in other languages", () => {
  for (const dateText of [
    "jusqu'au 14 mars 2027",
    "Jusqu’au 14 mars 2027",
    "bis 14. März 2027",
    "fino al 14 marzo 2027",
    "hasta el 14 de marzo de 2027",
    "t/m 14 maart 2027",
  ]) {
    const result = validate({ startDate: null, endDate: "2027-03-14", dateText, dateEvidence: dateText });
    assert.equal(result.accepted.length, 1, dateText);
  }
});

await test("ends a range at its explicit year even when opening hours follow", () => {
  const dateText = "17 July 2026 - 21 February 2027 10am – 5.30pm";
  assert.equal(
    validate({ startDate: "2026-07-17", endDate: "2027-02-21", dateText, dateEvidence: dateText }).accepted.length,
    1,
  );
});

await test("accepts an explicitly stated closing date without inventing the opening date", () => {
  assert.equal(
    validate({
      startDate: null,
      dateText: "On view through January 3, 2027",
      dateEvidence: "On view through January 3, 2027",
    }).accepted.length,
    1,
  );
});

await test("accepts a closing date announced with closes or ends, with or without its weekday", () => {
  for (const dateText of ["Closes Sunday, 3 January 2027", "Ends 3 January 2027", "Closes Sun, January 3, 2027"]) {
    const result = validate({ startDate: null, dateText, dateEvidence: dateText });
    assert.equal(result.accepted.length, 1, dateText);
  }
});

await test("accepts SVMA's explicit US numeric dot dates without inventing day precision", () => {
  for (const dateText of ["02.06.27 - 06.13.27", "02/06/27 - 06/13/27", "02.06.2027 - 06.13.2027"]) {
    assert.equal(
      validate({
        startDate: "2027-02-06",
        endDate: "2027-06-13",
        dateText,
        dateEvidence: dateText,
      }).accepted.length,
      1,
      dateText,
    );
  }
});

await test("accepts OMCA and SJMA date ranges whose endpoints include weekday labels", () => {
  for (const dateText of [
    "Friday, September 18, 2026—Sunday, December 27, 2026",
    "Fri., September 18, 2026 – Sun., December 27, 2026",
    "Friday, 18 September 2026 to Sunday, 27 December 2026",
    "Fri, 09/18/2026 - Sun, 12/27/2026",
  ]) {
    assert.equal(
      validate({
        startDate: "2026-09-18",
        endDate: "2026-12-27",
        dateText,
        dateEvidence: dateText,
      }).accepted.length,
      1,
      dateText,
    );
  }
});

await test("normalizes an HTML-split four-digit year in both captured quote binding and dates", () => {
  const dateText = "September 18, 2026 – January 3, 202\n7";
  assert.equal(
    validate({
      startDate: "2026-09-18",
      endDate: "2027-01-03",
      dateText,
      dateEvidence: dateText,
    }).accepted.length,
    1,
  );
  assert.equal(
    validate(
      {
        startDate: "2026-09-18",
        endDate: "2027-01-03",
        dateText: "September 18, 2026 – January 3, 2027",
        dateEvidence: "September 18, 2026 – January 3, 2027",
      },
      { text: `Example Art Museum\nA View of the Bay\n${dateText}` },
    ).accepted.length,
    1,
  );
});

await test("rejoins a year split by markup wherever a date prints it", () => {
  for (const [dateText, startDate, endDate, country] of [
    ["September 18, 202\n6 – January 3rd, 202\n7", "2026-09-18", "2027-01-03", "US"],
    ["December 1–12, 202\n6", "2026-12-01", "2026-12-12", "US"],
    ["du 5 février 202\n7 au 1er août 202\n7", "2027-02-05", "2027-08-01", "FR"],
    ["del 5 de octubre de 202\n6 al 4 de enero de 202\n7", "2026-10-05", "2027-01-04", "ES"],
    ["9 мая 202\n7 – 1 июня 202\n7", "2027-05-09", "2027-06-01", "RU"],
    ["1. 10. 202\n6 – 3.1.202\n7", "2026-10-01", "2027-01-03", "DE"],
    ["2026年12月1日〜202\n7年1月10日", "2026-12-01", "2027-01-10", "JP"],
    ["2026-12-01 – 202\n7-01-10", "2026-12-01", "2027-01-10", "US"],
  ] as const) {
    const result = validate(
      { startDate, endDate, dateText, dateEvidence: dateText },
      { museum: { ...museum, country } },
    );
    assert.equal(result.accepted.length, 1, dateText);
  }
});

await test("keeps a three-digit room or title number apart from the one-digit day after it", () => {
  for (const [titleEvidence, dateText, startDate, endDate] of [
    ["A View of the Bay\nGallery 101", "3 March 2027 – 5 May 2027", "2027-03-03", "2027-05-05"],
    ["A View of the Bay\nRaum 101", "1.10.2026 – 3.1.2027", "2026-10-01", "2027-01-03"],
    ["A View of the Bay\nSalle 101", "3 au 15 mars 2027", "2027-03-03", "2027-03-15"],
    ["A View of the Bay 150", "5 October 2026 – 3 January 2027", "2026-10-05", "2027-01-03"],
  ] as const) {
    const result = validate(
      { titleEvidence, startDate, endDate, dateText, dateEvidence: dateText },
      { museum: { ...museum, country: "DE" } },
    );
    assert.equal(result.accepted.length, 1, `${titleEvidence} / ${dateText}`);
  }
});

await test("subtracts de Saisset's explicit academic closure rather than bridging its gap", () => {
  const dateText = "September 22–December 11, 2026 (Closed November 21–30 for academic break)";
  for (const [startDate, endDate] of [
    ["2026-09-22", "2026-11-20"],
    ["2026-12-01", "2026-12-11"],
  ]) {
    assert.equal(
      validate({ startDate: startDate!, endDate: endDate!, dateText, dateEvidence: dateText }).accepted.length,
      1,
    );
  }
  assert.ok(
    validate({
      startDate: "2026-09-22",
      endDate: "2026-12-11",
      dateText,
      dateEvidence: dateText,
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
  assert.ok(
    validate({
      startDate: "2026-11-21",
      endDate: "2026-11-30",
      dateText,
      dateEvidence: dateText,
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("rejects ambiguous, invalid and out-of-bounds closure dates", () => {
  for (const dateText of [
    "September 22, 2026–December 11, 2027 (Closed November 21–30 for academic break)",
    "September 22–December 11, 2026 (Closed November 21–31 for academic break)",
    "September 22–December 11, 2026 (Closed December 12–20 for academic break)",
    "September 22–December 11, 2026 (Closed November 21–30) (Closed December 2–3)",
  ]) {
    assert.ok(
      validate({
        startDate: "2026-09-22",
        endDate: "2026-11-20",
        dateText,
        dateEvidence: dateText,
      }).rejected[0]?.reasons.includes("dates_not_supported"),
      dateText,
    );
  }
});

await test("does not take a title that says closed for a closure", () => {
  const dateText = "September 22–December 11, 2026";
  for (const title of ["Behind Closed Doors", "Closed Circuit", "Closure"]) {
    const show = { title, titleEvidence: title, startDate: "2026-09-22", dateText };
    assert.equal(validate({ ...show, endDate: "2026-12-11", dateEvidence: dateText }).accepted.length, 1, title);
    const withClosure = { ...show, dateEvidence: `${dateText} (Closed November 21–30 for academic break)` };
    assert.equal(validate({ ...withClosure, endDate: "2026-11-20" }).accepted.length, 1, title);
    assert.ok(
      validate({ ...withClosure, endDate: "2026-12-11" }).rejected[0]?.reasons.includes("dates_not_supported"),
      title,
    );
  }
});

await test("reads a show's dates beside its museum's weekly closing days", () => {
  const dates = "September 12, 2026 – January 3, 2027";
  for (const dateText of [
    `${dates}, closed Mondays`,
    `${dates} (Closed Mondays)`,
    `${dates} (closed on Mon. and Tue.)`,
    `${dates}, closed every Monday`,
    `${dates} (closed Thurs.)`,
    `${dates} (closed Mon–Wed)`,
    `${dates}, closed Mondays, 10am–5pm`,
    `${dates} (Closed Mondays, open Tue–Sun 10:00–17:00)`,
    `${dates} (Closed Mondays and public holidays)`,
    `Closed Mondays\n${dates}`,
    `Gallery 101\nClosed Mondays\nSaturday, ${dates}`,
    `closed Mondays and Tuesdays, ${dates}`,
    `Closed Mondays, ${dates} (closed Tuesdays)`,
  ]) {
    assert.equal(validate({ dateText, dateEvidence: dateText }).accepted.length, 1, dateText);
  }
});

await test("does not take a bare closed for a closure of the show", () => {
  const dates = "September 12, 2026 – January 3, 2027";
  for (const dateText of [
    `${dates} (Mondays closed)`,
    `${dates}, Mondays closed`,
    `${dates}\nMondays closed. Free admission.`,
    `${dates}, Mondays closed, open Tuesday to Sunday`,
    `${dates}\nTuesday–Sunday 10am–5pm, Monday closed`,
    `${dates}, Monday: closed`,
    `${dates}. Monday: Closed`,
    `${dates}\nMon: Closed; Tue–Sun: 10am–5pm`,
    `${dates}\nMonday: Closed\nTuesday–Sunday: 10am–5pm`,
    `${dates}\nWednesday 10am–5pm\nMonday Closed`,
    `Mondays closed; ${dates}`,
    `${dates}. Open daily except when the museum is closed.`,
    `${dates}. Café temporarily closed.`,
  ]) {
    assert.equal(validate({ dateText, dateEvidence: dateText }).accepted.length, 1, dateText);
  }
});

await test("still subtracts or rejects a dated closure named with a weekday", () => {
  const dates = "September 22–December 11, 2026";
  for (const [dateText, startDate, endDate, accepted] of [
    [`${dates} (Closed Mondays and November 21–30)`, "2026-09-22", "2026-11-20", 1],
    [`${dates} (Closed Mondays and November 21–30)`, "2026-09-22", "2026-12-11", 0],
    [`${dates} (Closed Mondays) (Closed November 21–30)`, "2026-12-01", "2026-12-11", 1],
    [`${dates} (Closed Saturday, November 21 – Monday, November 30)`, "2026-09-22", "2026-12-11", 0],
    [`${dates} (closed Monday 23 – Sunday 29)`, "2026-09-22", "2026-12-11", 0],
    ["Closed Tuesday, September 22 – Friday, December 11, 2026", "2026-09-22", "2026-12-11", 0],
    ["Closed Mondays and September 22 – December 11, 2026", "2026-09-22", "2026-12-11", 0],
    [`Closed Mondays, November 21–30, 2026; ${dates}`, "2026-09-22", "2026-12-11", 0],
    ["Opens September 22, 2026. Closed Mondays, November 21–30, 2026", "2026-11-21", "2026-11-30", 0],
  ] as const) {
    const result = validate({ startDate, endDate, dateText, dateEvidence: dateText });
    assert.equal(result.accepted.length, accepted, `${dateText} as ${startDate} to ${endDate}`);
  }
});

await test("still subtracts or rejects a break printed beside weekly closing days", () => {
  const dates = "September 22–December 11, 2026";
  const accepts = (dateText: string, startDate: string, endDate: string) =>
    validate({ startDate, endDate, dateText, dateEvidence: dateText }).accepted.length === 1;
  for (const dateText of [
    `Closed Mondays\n${dates} (Closed November 21–30 for academic break)`,
    `Closed Mondays, ${dates} (Closed November 21–30)`,
    `Closed Mondays, ${dates}, closed November 21–30`,
    `${dates}, closed Mondays (closed November 21–30)`,
    `${dates}, closed Mondays and closed November 21–30`,
    `${dates}, closed Mondays, closed – November 21–30`,
    `Mondays closed, ${dates} (Closed November 21–30)`,
    `${dates} (Closed November 21–30), Mondays closed`,
  ]) {
    assert.ok(accepts(dateText, "2026-09-22", "2026-11-20"), dateText);
    assert.ok(accepts(dateText, "2026-12-01", "2026-12-11"), dateText);
    assert.ok(!accepts(dateText, "2026-09-22", "2026-12-11"), dateText);
  }
  for (const dateText of [
    `Closed Mondays, ${dates} (closed November 21)`,
    `Closed Mondays, ${dates} (temporarily closed)`,
    `Closed Mondays, ${dates} (closed until further notice)`,
    `${dates}, closed Mondays (temporarily closed until further notice)`,
    `${dates}, closed Mondays (temporarily closed)`,
    `${dates} (temporarily closed)`,
    `${dates}, temporarily closed, reopening soon`,
    `${dates}\nTemporarily closed`,
    `${dates}, Mondays closed (temporarily closed)`,
  ]) {
    assert.ok(!accepts(dateText, "2026-09-22", "2026-12-11"), dateText);
  }
});

await test("allows an explicit-year closure in a published range crossing new year", () => {
  const dateText = "September 22, 2026–March 11, 2027 (Closed November 21–30, 2026)";
  assert.equal(
    validate({ startDate: "2026-12-01", endDate: "2027-03-11", dateText, dateEvidence: dateText }).accepted.length,
    1,
  );
});

await test("resolves numeric short years near the museum-local as-of year and rejects century ties", () => {
  const archived = validate({
    startDate: "1999-02-06",
    endDate: "1999-06-13",
    dateText: "02.06.99 - 06.13.99",
    dateEvidence: "02.06.99 - 06.13.99",
  });
  assert.ok(archived.rejected[0]?.reasons.includes("expired"));
  assert.ok(!archived.rejected[0]?.reasons.includes("dates_not_supported"));
  assert.ok(
    validate({
      startDate: "2099-02-06",
      endDate: "2099-06-13",
      dateText: "02.06.99 - 06.13.99",
      dateEvidence: "02.06.99 - 06.13.99",
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
  assert.ok(
    validate({
      startDate: "2076-02-06",
      endDate: "2076-06-13",
      dateText: "02.06.76 - 06.13.76",
      dateEvidence: "02.06.76 - 06.13.76",
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("does not turn a lone opening date into a same-day exhibition", () => {
  assert.ok(
    validate({
      startDate: "2026-10-12",
      endDate: "2026-10-12",
      dateText: "Opens October 12, 2026",
      dateEvidence: "Opens October 12, 2026",
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("accepts leap day only in a valid calendar year", () => {
  assert.equal(
    validate(
      {
        startDate: "2028-02-29",
        endDate: "2028-03-01",
        dateText: "February 29 – March 1, 2028",
        dateEvidence: "February 29 – March 1, 2028",
      },
      { asOfDate: "2028-02-29" },
    ).accepted.length,
    1,
  );
  assert.ok(validate({ startDate: "2027-02-29" }).rejected[0]?.reasons.includes("invalid_start_date"));
  assert.ok(validate({ endDate: "2027-02-29" }).rejected[0]?.reasons.includes("invalid_end_date"));
});

await test("rejects a reversed range", () => {
  assert.ok(validate({ startDate: "2027-01-04" }).rejected[0]?.reasons.includes("reversed_dates"));
});

await test("rejects fabricated days and dates collected from unrelated sentences", () => {
  assert.ok(validate({ endDate: "2027-01-04" }).rejected[0]?.reasons.includes("dates_not_supported"));
  assert.ok(
    validate({
      dateText: "Opening: September 12, 2026. Lecture: January 3, 2027.",
      dateEvidence: "Opening: September 12, 2026. Lecture: January 3, 2027.",
    }).rejected[0]?.reasons.includes("dates_not_supported"),
  );
});

await test("requires all quotations to come from the exact captured source page", () => {
  for (const [field, quote] of [
    ["titleEvidence", "A title not in the page"],
    ["venueEvidence", "A venue not in the page"],
    ["dateEvidence", "February 1 – December 1, 2026"],
    ["dateText", "February 1 – December 1, 2026"],
  ] as const) {
    const result = validate(
      { [field]: quote },
      { text: "Example Art Museum\nA View of the Bay\nSeptember 12, 2026 – January 3, 2027" },
    );
    assert.ok(result.rejected[0]?.reasons.includes("evidence_not_in_source"), field);
  }
});

await test("normalizes typography and whitespace without fabricating quotations", () => {
  assert.equal(
    validate({}, { text: "EXAMPLE ART MUSEUM\nA View of the Bay\nSeptember 12, 2026—January 3, 2027" }).accepted.length,
    1,
  );
});

await test("requires title evidence to identify the candidate title", () => {
  assert.ok(validate({ title: "Another Show" }).rejected[0]?.reasons.includes("title_not_supported"));
});

await test("binds detail-page dates to the main exhibition section", () => {
  const url = "https://museum.example/exhibitions/bay";
  const title = "A View of the Bay";
  const dates = "Closes Sunday, 3 January 2027";
  const ownText = `${title} Book now Exhibition ${dates}`;
  const candidate: ExhibitionCandidate = {
    title,
    url,
    startDate: null,
    endDate: "2027-01-03",
    dateText: dates,
    titleEvidence: title,
    venueEvidence: "Example Art Museum",
    dateEvidence: dates,
    kind: "temporary_exhibition",
    venueMatch: true,
    datePrecision: "day",
  };
  const check = (text: string, singleShow?: { heading: string; text: string }, dateEvidence = dates) =>
    validateExhibitions({
      museum,
      pages: [{ url, checkedAt: 1791579600000, text, sha256: "a".repeat(64), singleShow }],
      candidates: [{ ...candidate, dateEvidence }],
      asOfDate: "2026-10-09",
    });
  const page = `${title} | Example Art Museum\n${ownText}`;
  const section = { heading: title, text: ownText };
  for (const quote of [dates, `${title} ... ${dates}`, ownText]) {
    assert.equal(check(page, section, quote).accepted.length, 1, quote);
    assert.ok(
      check(page, { ...section, heading: "Paper Worlds" }, quote).rejected[0]?.reasons.includes(
        "title_not_in_date_evidence",
      ),
    );
  }
  assert.ok(check(page).rejected[0]?.reasons.includes("title_not_in_date_evidence"));
  const undated = `${title} Dates to be announced.`;
  const related = `Related exhibitions Paper Worlds Exhibition ${dates}`;
  const withRelated = `${title} | Example Art Museum\n${undated} ${related}`;
  for (const quote of [dates, `${title} ... ${dates}`, `${undated} ${related}`]) {
    assert.ok(
      check(withRelated, { heading: title, text: undated }, quote).rejected[0]?.reasons.includes(
        "title_not_in_date_evidence",
      ),
    );
  }
  const deep = `${title} ${"About the exhibition. ".repeat(120)}Exhibition ${dates}`;
  assert.equal(check(`${title} | Example Art Museum\n${deep}`, { heading: title, text: deep }).accepted.length, 1);
  assert.ok(check(withRelated, { heading: "", text: "" }).rejected[0]?.reasons.includes("title_not_in_date_evidence"));
});

await test("rejects a quote spanning two exhibition cards despite containing the requested title", () => {
  const result = validate({
    dateText: "September 12, 2026 – January 3, 2027\nAnother Show\nOctober 1, 2026 – December 31, 2026",
    dateEvidence: "September 12, 2026 – January 3, 2027\nAnother Show\nOctober 1, 2026 – December 31, 2026",
  });
  assert.ok(result.rejected[0]?.reasons.includes("ambiguous_date_evidence"));
});

await test("does not discard a quoted opening date from an explicit through range", () => {
  const result = validate({
    startDate: null,
    dateText: "September 12, 2026 through January 3, 2027",
    dateEvidence: "September 12, 2026 through January 3, 2027",
  });
  assert.ok(result.rejected[0]?.reasons.includes("dates_not_supported"));
});

await test("requires explicit split runs to account for every quoted date interval", () => {
  const result = validate({
    dateText: "October 1–12, 2026; November 1–12, 2026",
    dateEvidence: "October 1–12, 2026; November 1–12, 2026",
    intervals: [{ startDate: "2026-10-01", endDate: "2026-10-12", dateEvidence: "October 1–12, 2026" }],
  });
  assert.ok(result.rejected[0]?.reasons.includes("incomplete_intervals"));
});

await test("rejects permanent displays, events, unknown kinds, and wrong physical venues", () => {
  for (const kind of ["permanent", "event", "unknown"] as const) {
    assert.ok(validate({ kind }).rejected[0]?.reasons.includes("not_temporary_exhibition"));
  }
  assert.ok(validate({ venueMatch: false }).rejected[0]?.reasons.includes("wrong_venue"));
  assert.ok(
    validate(
      { venueEvidence: "Other Art Museum" },
      { text: "Other Art Museum\nA View of the Bay\nSeptember 12, 2026 – January 3, 2027" },
    ).rejected[0]?.reasons.includes("venue_not_supported"),
  );
});

await test("matches a long venue name whatever its spacing", () => {
  const pushkin = { ...museum, venueNames: ["Государственный музей изобразительных искусств имени А. С. Пушкина"] };
  const venueEvidence = "Государственный музей изобразительных искусств имени А.С. Пушкина";
  assert.equal(
    validate(
      { venueEvidence },
      { museum: pushkin, text: `${venueEvidence}\nA View of the Bay\nSeptember 12, 2026 – January 3, 2027` },
    ).accepted.length,
    1,
  );
});

await test("accepts a short venue name only as a whole word", () => {
  const withAliases = { ...museum, name: "Example Art Museum", venueNames: ["V&A", "Met"] };
  const venue = (venueEvidence: string) =>
    validate(
      { venueEvidence },
      { museum: withAliases, text: `${venueEvidence}\nA View of the Bay\nSeptember 12, 2026 – January 3, 2027` },
    );
  assert.equal(venue("V&A South Kensington").accepted.length, 1);
  assert.equal(venue("The Met Fifth Avenue").accepted.length, 1);
  assert.ok(venue("Kismet Hall").rejected[0]?.reasons.includes("venue_not_supported"));
});

await test("accepts short CJK venue names within prose without spaces", () => {
  for (const [name, venueEvidence] of [
    ["森美術館", "森美術館で開催"],
    ["故宫", "故宫展览"],
    ["리움", "리움에서 전시"],
  ]) {
    const result = validate(
      { venueEvidence },
      {
        museum: { ...museum, venueNames: [name!] },
        text: `${venueEvidence}\nA View of the Bay\nSeptember 12, 2026 – January 3, 2027`,
      },
    );
    assert.equal(result.accepted.length, 1, name);
  }
});

await test("requires a captured URL on a curated official source host", () => {
  const candidate = validate().accepted[0]!;
  assert.ok(
    validateExhibitions({
      museum,
      candidates: [candidate],
      pages: [],
      asOfDate: "2026-10-09",
    }).rejected[0]?.reasons.includes("source_not_captured"),
  );
  assert.ok(validate({ url: "https://impostor.example/show" }).rejected[0]?.reasons.includes("unapproved_source"));
});

await test("deduplicates a title and interval across sources while keeping distinct shows", () => {
  const first = validate().accepted[0]!;
  const result = validateExhibitions({
    museum,
    pages: [
      {
        url: first.url,
        checkedAt: first.checkedAt,
        sha256: first.sourceSha256,
        text: "Example Art Museum\nA View of the Bay\nSeptember 12, 2026 – January 3, 2027\nAnother Show\nSeptember 12, 2026 – January 3, 2027",
      },
      {
        url: "https://museum.example/exhibitions",
        checkedAt: first.checkedAt,
        sha256: "b".repeat(64),
        text: "Example Art Museum\nA View of the Bay\nSeptember 12, 2026 – January 3, 2027",
      },
    ],
    candidates: [
      first,
      { ...first, title: "a view of the bay" },
      { ...first, url: "https://museum.example/exhibitions" },
      {
        ...first,
        title: "Another Show",
        titleEvidence: "Another Show",
        dateEvidence: "Another Show\nSeptember 12, 2026 – January 3, 2027",
      },
    ],
    asOfDate: "2026-10-09",
  });
  assert.equal(result.accepted.length, 2);
  assert.equal(result.rejected.filter(({ reasons }) => reasons.includes("duplicate")).length, 2);
  assert.equal(result.accepted[0]?.url, first.url);
  assert.equal(result.accepted[0]?.sourceSha256, first.sourceSha256);
});

await test("keeps separate candidates for every run beneath a title printed only once", () => {
  const base = validate().accepted[0]!;
  for (const dates of [
    "October 1–12, 2026; November 1–12, 2026",
    "October 1–12, 2026 and November 1–12, 2026",
    "2026-10-01 – 2026-10-12; November 1–12, 2026",
  ]) {
    const dateEvidence = `${base.title}\n${dates}`;
    const candidates = [
      { ...base, startDate: "2026-10-01", endDate: "2026-10-12", dateText: dates, dateEvidence },
      { ...base, startDate: "2026-11-01", endDate: "2026-11-12", dateText: dates, dateEvidence },
    ];
    const pages = [
      { url: base.url, checkedAt: base.checkedAt, sha256: base.sourceSha256, text: `${museum.name}\n${dateEvidence}` },
    ];
    const result = validateExhibitions({ museum, candidates, pages, asOfDate: "2026-10-09" });
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(
      result.accepted.map(({ startDate, endDate }) => [startDate, endDate]),
      [
        ["2026-10-01", "2026-10-12"],
        ["2026-11-01", "2026-11-12"],
      ],
    );
    const later = validateExhibitions({ museum, candidates, pages, asOfDate: "2026-10-20" });
    assert.deepEqual(
      later.accepted.map(({ startDate }) => startDate),
      ["2026-11-01"],
    );
    assert.ok(later.rejected[0]?.reasons.includes("expired"));
  }
});

await test("does not join periods separated by another show's title or descriptive text", () => {
  for (const separator of ["\nAnother Show\n", "; Another Show: ", "; a lecture runs "]) {
    const dates = `October 1–12, 2026${separator}November 1–12, 2026`;
    const result = validate({ startDate: "2026-11-01", endDate: "2026-11-12", dateText: dates, dateEvidence: dates });
    assert.ok(result.rejected[0]?.reasons.includes("ambiguous_date_evidence"));
  }
});

await test("checks each split run independently, including expired runs", () => {
  const result = validate({
    dateText: "September 1–12, 2026; November 1–12, 2026",
    dateEvidence: "September 1–12, 2026; November 1–12, 2026",
    intervals: [
      { startDate: "2026-09-01", endDate: "2026-09-12", dateEvidence: "September 1–12, 2026" },
      { startDate: "2026-11-01", endDate: "2026-11-12", dateEvidence: "November 1–12, 2026" },
    ],
  });
  assert.equal(result.accepted.length, 1);
  assert.equal(result.accepted[0]?.startDate, "2026-11-01");
  assert.ok(result.rejected[0]?.reasons.includes("expired"));
});

await test("accepts nothing from a captured page without text", () => {
  const result = validate({}, { text: " " });
  assert.deepEqual(result.accepted, []);
  assert.ok(result.rejected[0]?.reasons.includes("source_unavailable"));
});

await test("requires a valid as-of calendar date", () => {
  assert.throws(() => validate({}, { asOfDate: "2026-02-30" }), /asOfDate/);
});
