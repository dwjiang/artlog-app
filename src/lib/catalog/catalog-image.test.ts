import { pageSizedImage } from "./catalog-image";

describe("page-sized catalog pictures", () => {
  it.each(["https://images.metmuseum.org/CRDImages/ep/web-large/DT1567.jpg", "not a url"])("leaves %s alone", (url) => {
    expect(pageSizedImage(url)).toBe(url);
  });
});
