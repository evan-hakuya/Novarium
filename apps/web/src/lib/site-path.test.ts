import { expect, it } from "vitest";
import { isSitePath } from "./site-path";

it("只接受站内路径", () => {
  for (const path of ["/", "/books/1/reprocess?edit=true&chapter=2", "/?q=//a"]) expect([path, isSitePath(path)]).toEqual([path, true]);
  for (const path of ["", "books", "//evil.example", "/\\evil.example", "/\t/evil.example", "https://evil.example", "javascript:alert(1)"]) expect([path, isSitePath(path)]).toEqual([path, false]);
});
