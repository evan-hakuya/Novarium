// EPUB 注脚：convertEpub 在段内原位置写 `<note>注释文字</note>`，注释里没有尖括号（ADR 0010）。
const NOTE = /<note>([^<]*)<\/note>/g;
/** 行尾的注脚：智能分段判断上一行结尾时不看它们（#365）。 */
export const TRAILING_NOTES = /(?:<note>[^<]*<\/note>)+$/;

/** 清洗前把注释换成编号 `<note>0</note>`，清洗（拆段、过滤、去行尾数字）就碰不到注释文字；restore 换回原文。 */
export function shelveNotes(text: string): { text: string; restore: (cleaned: string) => string } {
  if (!text.includes("<note>")) return { text, restore: (cleaned) => cleaned };
  const shelved: string[] = [];
  const out = text.replace(NOTE, (_, note: string) => `<note>${shelved.push(note) - 1}</note>`);
  return { text: out, restore: (cleaned) => cleaned.replace(/<note>(\d+)<\/note>/g, (whole, i: string) => (shelved[+i] === undefined ? whole : `<note>${shelved[+i]}</note>`)) };
}

/** 注脚改写成文字「〔注：…〕」：TXT 整理稿等不能显示注脚的地方用。 */
export const notesAsText = (text: string) => (text.includes("<note>") ? text.replace(NOTE, "〔注：$1〕") : text);
