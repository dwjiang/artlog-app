import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { reportError } from "@/lib/observability";

import { LoadingImage } from "./loading-image";

jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

it("keeps the ghost until the image loads and starts a fresh ghost for a changed source", async () => {
  const props = {
    uri: "file:///first.jpg",
    label: "Artwork",
    style: { width: 120, height: 160 },
  };
  const view = await render(<LoadingImage {...props} />);
  expect(screen.getByRole("progressbar", { name: "Loading image: Artwork" })).toBeOnTheScreen();
  expect(screen.queryByText(/Loading/)).toBeNull();
  await fireEvent(screen.getByLabelText("Artwork"), "load", {
    nativeEvent: { source: { width: 120, height: 160 } },
  });
  expect(screen.queryByRole("progressbar")).toBeNull();
  await view.rerender(<LoadingImage {...props} uri="file:///second.jpg" />);
  expect(screen.getByRole("progressbar")).toBeOnTheScreen();
});

it("ends loading on failure, keeps an accessible fallback, and retries a new source", async () => {
  const onError = jest.fn();
  const props = {
    uri: "file:///broken.jpg",
    label: "Artwork",
    style: { width: 120, height: 160 },
    onError,
  };
  const view = await render(<LoadingImage {...props} />);
  await fireEvent(screen.getByLabelText("Artwork"), "error", {
    nativeEvent: { error: "Unavailable" },
  });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), "media.load", {
    level: "warning",
    data: { source: "local", source_kind: "file", failure_kind: "other" },
  });
  expect(JSON.stringify(jest.mocked(reportError).mock.calls)).not.toContain("file:///broken.jpg");
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole("image", { name: "Artwork: image unavailable" })).toBeOnTheScreen();
  await view.rerender(<LoadingImage {...props} uri="file:///replacement.jpg" />);
  expect(screen.getByRole("progressbar")).toBeOnTheScreen();
});

it("draws the caller's fallback in place of the unavailable view when the image fails", async () => {
  await render(
    <LoadingImage
      uri="https://museum.example/gone.jpg"
      label="Photo of the museum"
      style={{ width: 120, height: 160 }}
      fallback={<Text>Museum placeholder</Text>}
    />,
  );
  await fireEvent(screen.getByLabelText("Photo of the museum"), "error", { nativeEvent: { error: "Unavailable" } });
  expect(screen.getByText("Museum placeholder")).toBeOnTheScreen();
  expect(screen.queryByRole("image", { name: "Photo of the museum: image unavailable" })).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("passes the native error string and remote source to privacy-safe diagnostics", async () => {
  await render(
    <LoadingImage
      uri="https://images.example.org/private.jpg?token=secret"
      label="Artwork"
      style={{ width: 120, height: 160 }}
    />,
  );
  await fireEvent(screen.getByLabelText("Artwork"), "error", {
    nativeEvent: { error: "Download marked as failed because of invalid response status code 403" },
  });
  expect(reportError).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Image load failed (HTTP 403)" }),
    "media.load",
    {
      level: "warning",
      data: {
        source: "remote",
        source_kind: "https",
        failure_kind: "http",
        requested_host: "images.example.org",
        status_code: 403,
      },
    },
  );
});
