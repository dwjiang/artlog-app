import { offerProfileSetup, takeProfileSetupOffer, takeProfileSetupOfferFor } from "./profile-setup-offer";

beforeEach(() => {
  takeProfileSetupOffer();
});

it.each([
  ["an account that already has a profile", { linked: true, hasProfile: true }],
  ["a guest", { linked: false, hasProfile: false }],
])("drops the offer for %s instead of leaving it for a later screen", (_label, account) => {
  offerProfileSetup({ name: "Alex Morgan" });
  expect(takeProfileSetupOfferFor(account)).toBeUndefined();
  expect(takeProfileSetupOffer()).toBeUndefined();
});
