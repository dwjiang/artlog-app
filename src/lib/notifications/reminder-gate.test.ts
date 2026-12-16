import { reminderGate } from "./reminder-gate";

it("turns reminders off as soon as either the permission or the switch says no", () => {
  for (const permission of ["denied", "undetermined"] as const) {
    expect(reminderGate(permission, true)).toBe("off");
    expect(reminderGate(permission, undefined)).toBe("off");
  }
  expect(reminderGate("granted", false)).toBe("off");
  expect(reminderGate(undefined, false)).toBe("off");
});

it("turns reminders on only once notifications are allowed and the switch is on", () => {
  expect(reminderGate("granted", true)).toBe("on");
});

it("holds while the permission or the switch is still unknown and neither says no", () => {
  expect(reminderGate(undefined, true)).toBe("unknown");
  expect(reminderGate("granted", undefined)).toBe("unknown");
  expect(reminderGate(undefined, undefined)).toBe("unknown");
});
