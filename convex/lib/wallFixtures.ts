import { api } from "../_generated/api";
import type { Harness } from "../test.helpers";
import { linkedAccount, seedSave } from "./testFactories";

let readers = 0;
// Sequential defaults keep random hex out of usernames, where the profanity filter reads it as leetspeak.
export async function wallFixture(t: Harness, sub = String(++readers)) {
  const device = await linkedAccount(t, sub);
  const { deviceId, accountId, scope } = device;
  const profile = await device.as.action(api.profiles.create, {
    username: `reader_${sub}`,
    name: "Reader",
  });
  const saveLocalId = crypto.randomUUID();
  const saveId = await t.run((ctx) =>
    seedSave(ctx, deviceId, {
      owner: { kind: "account", accountId },
      localId: saveLocalId,
      snapshot: { title: "Saved title", artist: "Saved artist", date: "1900", medium: "Oil" },
    }),
  );
  const layout = { x: 0, y: 0, width: 0.5, layer: 0, frame: "oak" as const };
  const selection = { placementId: crypto.randomUUID(), saveLocalId, layout };
  const input = { scope, revision: 0, color: "#45524B", items: [selection] };
  return {
    ...device,
    profile,
    saveId,
    saveLocalId,
    layout,
    selection,
    input,
  };
}
