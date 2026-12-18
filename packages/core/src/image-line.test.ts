import { describe, expect, it } from "vitest";
import { imageLinePath } from "./image-line";

describe("imageLinePath", () => {
  it("取出 EPUB 内的相对路径", () => {
    expect(imageLinePath('<img src="OEBPS/Images/a b.jpg">')).toBe("OEBPS/Images/a b.jpg");
    expect(imageLinePath('  <img src="x.png">  ')).toBe("x.png");
  });
  it("带协议的地址、空路径和非插图行都不算", () => {
    expect(imageLinePath('<img src="https://example.com/a.jpg">')).toBeNull();
    expect(imageLinePath('<img src="data:image/png;base64,AA">')).toBeNull();
    expect(imageLinePath('<img src="">')).toBeNull();
    expect(imageLinePath('正文 <img src="a.jpg">')).toBeNull();
  });
});
