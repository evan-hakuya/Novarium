import { DEFAULT_PROCESS_OPTIONS, processManuscript } from "@novarium/core";
import { describe, expect, it } from "vitest";
import { DRAFT_TTL_MS, DRAFT_VERSION, usableDraft } from "./import-draft";
import { editParagraph } from "./manual-edits";

const encoder = new TextEncoder();

describe("usableDraft", () => {
  it("offers a fresh draft with manual edits, not an expired or empty one", async () => {
    const raw = encoder.encode(["第一章 甲", "好。", "又一段。"].join("\n"));
    const d = await processManuscript(raw, DEFAULT_PROCESS_OPTIONS);
    const v = { ...d, text: encoder.encode(d.text) };
    const options = editParagraph(DEFAULT_PROCESS_OPTIONS, v, v.chapters[0]!, "又一段。", 0, "改过。")!;
    const draft = { v: DRAFT_VERSION, hash: "h", options, at: 1000 };
    expect(usableDraft({ ...draft, v: DRAFT_VERSION + 1 }, 1000)).toBeUndefined();
    expect(usableDraft(draft, 1000 + DRAFT_TTL_MS - 1)).toBe(draft);
    expect(usableDraft(draft, 1000 + DRAFT_TTL_MS)).toBeUndefined();
    expect(usableDraft({ ...draft, options: DEFAULT_PROCESS_OPTIONS }, 1000)).toBeUndefined();
    expect(usableDraft(undefined, 1000)).toBeUndefined();
  });
});
