import { imageLinePath } from "@novarium/core/image-line";
import { notesAsText } from "@novarium/core/note";

/** 整理稿下载需要的章节字段，按阅读顺序排列，正文字节区间递增。 */
export interface AssembleChapter {
  title: string;
  volume: string | null;
  byteOffset: number;
  byteLength: number;
}

/**
 * 把版本正文按章节索引拼成整理稿：开头写 head，卷变化时写卷名，每章写索引里的标题，再写正文。
 * 版本正文里的原标题行与卷名行不输出，修复后的标题以索引为准。逐块处理，不把整本书读进内存。
 */
export function assembleText(source: ReadableStream<Uint8Array>, head: string, chapters: readonly AssembleChapter[]) {
  const encoder = new TextEncoder();
  let pos = 0;
  let i = 0;
  let headed = false;
  let volume: string | null = null;
  let last = 0;
  const emit = (ctl: TransformStreamDefaultController<Uint8Array>, bytes: Uint8Array) => {
    if (bytes.byteLength === 0) return;
    ctl.enqueue(bytes);
    last = bytes[bytes.byteLength - 1]!;
  };
  // 前面的内容以换行结束时补一个空行，否则补两个换行。
  const header = (ctl: TransformStreamDefaultController<Uint8Array>, c: AssembleChapter) => {
    const newVolume = c.volume !== null && c.volume !== volume;
    volume = c.volume;
    const lead = last === 10 ? "\n" : "\n\n";
    // 卷名后、第一章前的正文以卷名为标题，卷名已写过，不再重复。
    const title = newVolume && c.title === c.volume ? "" : `${c.title}\n\n`;
    emit(ctl, encoder.encode(`${lead}${newVolume ? `${c.volume}\n\n` : ""}${title}`));
    headed = true;
  };
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      start(ctl) {
        emit(ctl, encoder.encode(head));
      },
      transform(chunk, ctl) {
        const end = pos + chunk.byteLength;
        while (i < chapters.length) {
          const c = chapters[i]!;
          if (!headed) {
            if (c.byteLength > 0 && c.byteOffset >= end) break;
            header(ctl, c);
          }
          const from = Math.max(c.byteOffset, pos);
          const to = Math.min(c.byteOffset + c.byteLength, end);
          if (to > from) emit(ctl, chunk.subarray(from - pos, to - pos));
          if (c.byteOffset + c.byteLength > end) break;
          i++;
          headed = false;
        }
        pos = end;
      },
      flush(ctl) {
        // 结尾的空章节，或正文文件比索引短时，仍写出剩下的标题。
        for (; i < chapters.length; i++, headed = false) if (!headed) header(ctl, chapters[i]!);
      },
    }),
  );
}

/**
 * 去掉 EPUB 插图行：TXT 整理稿里它们只是看不了的路径；注脚改写成「〔注：…〕」（ADR 0010）。逐行处理，跨块的半行先缓存。
 * 后面的空行保留：EPUB 正文没有空行，插图后的空行是章与章之间补的。
 */
export function toDownloadText(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let rest = "";
  const keep = (line: string) => imageLinePath(line) === null;
  return source
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(
      new TransformStream<string, string>({
        transform(chunk, ctl) {
          const lines = (rest + chunk).split("\n");
          rest = lines.pop()!;
          const out = lines.filter(keep);
          if (out.length) ctl.enqueue(out.map((l) => `${notesAsText(l)}\n`).join(""));
        },
        flush(ctl) {
          if (rest && keep(rest)) ctl.enqueue(notesAsText(rest));
        },
      }),
    )
    .pipeThrough(new TextEncoderStream());
}
