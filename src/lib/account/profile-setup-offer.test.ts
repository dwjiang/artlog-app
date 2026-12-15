import { offerProfileSetup, takeProfileSetupOffer, takeProfileSetupOfferFor } from "./profile-setup-offer";

beforeEach(() => {
  takeProfileSetupOffer();
});

it("hands the offer to a linked account that still needs a profile, once", () => {
  offerProfileSetup({ name: "Alex Morgan" });
  expect(takeProfileSetupOfferFor({ linked: true, hasProfile: false })).toEqual({ name: "Alex Morgan" });
  expect(takeProfileSetupOfferFor({ linked: true, hasProfile: false })).toBeUndefined();
});

it.each([
  ["an account that already has a profile", { linked: true, hasProfile: true }],
  ["a guest", { linked: false, hasProfile: false }],
])("drops the offer for %s instead of leaving it for a later screen", (_label, account) => {
  offerProfileSetup({ name: "Alex Morgan" });
  expect(takeProfileSetupOfferFor(account)).toBeUndefined();
  expect(takeProfileSetupOffer()).toBeUndefined();
});
