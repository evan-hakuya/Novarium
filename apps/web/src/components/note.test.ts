import { isValidElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { noteAt, noteCount, withNotes } from "./note";

const text = "风吹过山岗<note>山岗：低矮的山。note</note>。后来<note>又一条</note>";

describe("footnote helpers (#367)", () => {
  it("locates the note around a position and counts notes", () => {
    expect(noteCount(text)).toBe(2);
    expect(noteCount("没有注")).toBe(0);
    const at = noteAt(text, text.indexOf("低矮"))!;
    expect(text.slice(at.start, at.end)).toBe("<note>山岗：低矮的山。note</note>");
    expect(at.inner).toBe(text.indexOf("山岗："));
    expect(noteAt(text, 0)).toBeNull();
    expect(noteAt(text, text.indexOf("<note>"))).toBeNull();
  });

  it("ignores broken or cut-off tags", () => {
    expect(noteCount("<note>甲")).toBe(0);
    expect(noteCount("甲<no")).toBe(0);
  });

  it("numbers markers from base", () => {
    const out = withNotes("a<note>x</note>b<note>y</note>", 3) as ReactElement<{ n: number; note: string }>[];
    const notes = out.filter(isValidElement).map((e) => [e.props.n, e.props.note]);
    expect(notes).toEqual([
      [4, "x"],
      [5, "y"],
    ]);
    expect(withNotes("没有注")).toBe("没有注");
  });
});
