import { pageSizedImage } from "./catalog-image";

describe("page-sized catalog pictures", () => {
  it.each(["Special:Redirect/file", "Special:FilePath"])("asks Commons' %s for a larger standard width", (page) => {
    const picture = `https://commons.wikimedia.org/wiki/${page}/Claude%20Monet%20-%20Water%20Lilies.jpg`;
    expect(pageSizedImage(`${picture}?width=330`)).toBe(`${picture}?width=1280`);
  });

  it.each([
    "https://images.metmuseum.org/CRDImages/ep/web-large/DT1567.jpg",
    "https://images.example.org/picture.jpg?width=330",
    "not a url",
  ])("leaves %s alone", (url) => {
    expect(pageSizedImage(url)).toBe(url);
  });
});
