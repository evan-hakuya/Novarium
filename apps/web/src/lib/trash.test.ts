import { expect, it } from "vitest";
import { daysLeft } from "./trash";

it("剩余天数向上取整，至少显示 1 天", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  expect(daysLeft("2027-01-21T12:00:00Z", now)).toBe(30);
  expect(daysLeft("2026-12-24T11:00:00Z", now)).toBe(2);
  expect(daysLeft("2026-12-22T12:10:00Z", now)).toBe(1);
  expect(daysLeft("2026-12-22T11:00:00Z", now)).toBe(1);
});
