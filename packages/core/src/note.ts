// EPUB 注脚：convertEpub 在段内原位置写 `<note>注释文字</note>`，注释里没有尖括号（ADR 0010）。
export const NOTE = /<note>([^<]*)<\/note>/g;

/** 注脚改写成文字「〔注：…〕」：TXT 整理稿等不能显示注脚的地方用。 */
export const notesAsText = (text: string) => (text.includes("<note>") ? text.replace(NOTE, "〔注：$1〕") : text);
