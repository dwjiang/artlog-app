import { museumMapCamera } from "./map-camera";
import type { ExploreMuseum } from "./types";

const museum = (name: string, lat: number, lng: number): ExploreMuseum => ({ id: name, name, lat, lng });
const abbadia = museum("Abbadia Castle", 43.3775, -1.749167);
const newYork = museum("A La Vieille Russie", 40.7643, -73.9728);
const nearby = museum("Nearby museum", 43.4, -1.7);

it("opens around the leading museum even when alphabetical entries cross an ocean", () => {
  const camera = museumMapCamera([abbadia, newYork, nearby], 0.55, 0.84)!;
  expect(camera.coordinates!.latitude).toBeGreaterThan(43);
  expect(camera.coordinates!.latitude).toBeLessThan(44);
  expect(camera.coordinates!.longitude).toBeGreaterThan(-2);
  expect(camera.coordinates!.longitude).toBeLessThan(-1);
  expect(camera.zoom).toBeGreaterThan(10);
});

it("follows a distance-ordered leading museum instead of assuming a country's mainland", () => {
  expect(museumMapCamera([newYork, abbadia, nearby], 0.55, 0.84)).toEqual(museumMapCamera([newYork], 0.55, 0.84));
});

it("keeps museums across town from each other in view, zooming out less where the map is wide", () => {
  const sfmoma = museum("San Francisco Museum of Modern Art", 37.7857, -122.4011);
  const deYoung = museum("de Young Museum", 37.7715, -122.4687);
  const { coordinates, zoom } = museumMapCamera([sfmoma, deYoung], 0.67, 0.69)!;
  // expo-maps shows at least 360 / 2 ** zoom degrees each way.
  const reach = 180 / 2 ** zoom!;
  for (const { lat, lng } of [sfmoma, deYoung]) {
    expect(Math.abs(lat - coordinates!.latitude!)).toBeLessThan(reach);
    expect(Math.abs(lng - coordinates!.longitude!)).toBeLessThan(reach);
  }
  expect(museumMapCamera([sfmoma, deYoung], 0.67, 3)!.zoom).toBeGreaterThan(zoom!);
});

it("leaves the native camera unset while no museums are available", () => {
  expect(museumMapCamera([], 0.55, 0.84)).toBeUndefined();
});
