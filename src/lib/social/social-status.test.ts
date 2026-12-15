import { canReadPublic, needsToJoin, type SocialStatus } from "./social-status";

it("lets any settled viewer read public posts and asks guests and profile-less accounts to join before acting", () => {
  const statuses: SocialStatus[] = ["offline", "error", "loading", "signed-out", "profile-required", "ready"];
  expect(statuses.filter(canReadPublic)).toEqual(["signed-out", "profile-required", "ready"]);
  expect(statuses.filter(needsToJoin)).toEqual(["signed-out", "profile-required"]);
});
