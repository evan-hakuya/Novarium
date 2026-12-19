import { imageLinePath, openZip } from "@novarium/core";
import { createContext, Fragment, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { noteCount, withNotes } from "@/components/note";

/** 由 EPUB 内的路径取插图地址；取不到时为 null（ADR 0010）。 */
export type ImageSource = (path: string) => Promise<string | null>;

/** 没有提供时（批量导入的检查视图等），插图行照旧显示成文字。 */
export const ImageSourceContext = createContext<ImageSource | null>(null);

/** 书页：插图由服务端按当前版本给出。 */
export const serverImageSource = (bookId: string, versionId: string): ImageSource => async (path) =>
  `/api/images/${bookId}/${versionId}/${path.split("/").map(encodeURIComponent).join("/")}`;

/** 从内存里的 EPUB 字节取图，按路径缓存 blob URL。TXT 原稿打不开 zip，一律为 null。 */
function localImageSource(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const urls = new Map<string, Promise<string | null>>();
  let zip: ReturnType<typeof openZip> | null | undefined;
  const source: ImageSource = (path) => {
    let url = urls.get(path);
    if (!url) {
      url = (async () => {
        if (zip === undefined) {
          try {
            zip = openZip(bytes);
          } catch {
            zip = null;
          }
        }
        const data = await zip?.read(path).catch(() => null);
        return data ? URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>])) : null;
      })();
      urls.set(path, url);
    }
    return url;
  };
  const revoke = () => {
    for (const url of urls.values()) url.then((u) => u && URL.revokeObjectURL(u));
    urls.clear();
  };
  return { source, revoke };
}

/** 导入页、重新整理页用：字节变化或卸载时释放 blob URL。 */
export function useLocalImageSource(bytes: ArrayBuffer | null | undefined): ImageSource | null {
  const local = useMemo(() => (bytes ? localImageSource(bytes) : null), [bytes]);
  useEffect(() => () => local?.revoke(), [local]);
  return local?.source ?? null;
}

export function EpubImage({ path, line, source }: { path: string; line: string; source: ImageSource }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setSrc(undefined);
    source(path).then((u) => live && setSrc(u), () => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [source, path]);
  // 取不到图时退回原来的文字，与没有插图支持时一样。
  if (src === null) return <>{line}</>;
  if (src === undefined) return <span data-epub-image role="img" aria-label="插图加载中" className="block min-h-24" />;
  return <img data-epub-image src={src} alt="插图" loading="lazy" className="mx-auto my-2 block h-auto max-w-full" onError={() => setSrc(null)} />;
}

// 独占一行的插图行（含行尾换行）。
const IMAGE_LINES = /^([^\S\n]*<img src="[^"\n]+">[^\S\n]*)(?:\n|$)/m;

/**
 * 把正文里的 EPUB 插图行换成图片、注脚换成标记（#367），其他文字原样输出。没有插图来源时插图行照旧是文字。
 * base 是这段之前本章已有几个注，用来接着编号。
 */
export function useWithImages(): (text: string, base?: number) => ReactNode {
  const source = useContext(ImageSourceContext);
  return (text, base = 0) => {
    if (!source || !text.includes("<img ")) return withNotes(text, base);
    const out: ReactNode[] = [];
    let rest = text;
    let plain = "";
    let n = base;
    const flush = () => {
      out.push(<Fragment key={out.length}>{withNotes(plain, n)}</Fragment>);
      n += noteCount(plain);
    };
    for (let m = IMAGE_LINES.exec(rest); m; m = IMAGE_LINES.exec(rest)) {
      const path = imageLinePath(m[1]!);
      plain += rest.slice(0, m.index);
      if (path === null) plain += m[0];
      else {
        if (plain) flush();
        plain = "";
        out.push(<EpubImage key={out.length} path={path} line={m[0]} source={source} />);
      }
      rest = rest.slice(m.index + m[0].length);
    }
    plain += rest;
    if (plain) flush();
    return out;
  };
}
