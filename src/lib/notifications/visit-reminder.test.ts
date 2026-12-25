import { visitReminderAt } from "./visit-reminder";

const at = (hours: number, minutes = 0) => new Date(2026, 9, 3, hours, minutes).getTime();

it("stays quiet when the reminder would land late at night", () => {
  expect(visitReminderAt(at(18, 59))).toBe(at(21, 59));
  expect(visitReminderAt(at(19))).toBeUndefined();
  expect(visitReminderAt(at(23))).toBeUndefined();
});
