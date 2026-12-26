import type { VenueView } from "@/lib/venue/use-venue";

/** A loaded venue view whose actions only record their calls. */
export function venueView(view: Pick<VenueView, "status"> & Partial<VenueView>): VenueView {
  return {
    hydrated: true,
    options: [],
    resolve: jest.fn(),
    keepLocated: jest.fn(),
    confirm: jest.fn(),
    dismiss: jest.fn(),
    declinePrompt: jest.fn(),
    promptChooser: jest.fn(),
    end: jest.fn(),
    discard: jest.fn(),
    startVisit: jest.fn(),
    move: jest.fn(),
    ...view,
  };
}
