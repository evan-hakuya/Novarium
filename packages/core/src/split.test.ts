import { describe, expect, it } from "vitest";
import { checkChapterPattern, findCandidateLines, PREFACE_TITLE, splitChapters, WHOLE_BOOK_TITLE } from "./split";
import { readChapter } from "./test-helpers";
import { isChapterTitleLine } from "./vendor/novel-processor/regex";

const builtin = { chapterPattern: null };

describe("splitChapters", () => {
  it("splits on built-in titles and reads each body back by byte range", () => {
    const text = [
      "书名：测试之书",
      "作者：某人",
      "",
      "序章 风起",
      "　　开篇的故事。",
      "",
      "第一章 少年",
      "　　他走进客栈，要了一碗面。",
      "　　面很烫。",
      "",
      "第十二章 归来",
      "　　一切都结束了。",
      "番外 后日谈",
      "　　多年以后。",
    ].join("\n");
    const chapters = splitChapters(text, builtin);

    expect(chapters.map((c) => [c.order, c.title, c.number])).toEqual([
      [0, PREFACE_TITLE, null],
      [1, "序章 风起", null],
      [2, "第一章 少年", 1],
      [3, "第十二章 归来", 12],
      [4, "番外 后日谈", null],
    ]);
    expect(chapters.map((c) => readChapter(text, c))).toEqual([
      "书名：测试之书\n作者：某人",
      "　　开篇的故事。",
      "　　他走进客栈，要了一碗面。\n　　面很烫。",
      "　　一切都结束了。",
      "　　多年以后。",
    ]);
  });

  it("parses Chinese numerals, Arabic numerals and 万-level numbers", () => {
    const text = [
      "第一千零二章 甲",
      "内容。",
      "第1003章 乙",
      "内容。",
      "第一万章 丙",
      "内容。",
      "第壹拾贰章 丁",
      "内容。",
    ].join("\n");
    expect(splitChapters(text, builtin).map((c) => c.number)).toEqual([1002, 1003, 10000, 12]);
  });

  it("recognises numbered titles such as 「12. 标题」", () => {
    const text = "1. 开始\n内容。\n2. 继续\n内容。";
    expect(splitChapters(text, builtin).map((c) => [c.title, c.number])).toEqual([
      ["1. 开始", 1],
      ["2. 继续", 2],
    ]);
  });

  it("splits 「第N话」 chapters, but a bare 「二话不说」 stays body", () => {
    const text = ["第一话 开端", "　　二话不说，他转身就走。", "二话不说", "第2话 继续", "　　内容。", "第三话", "　　内容。"].join("\n");
    expect(splitChapters(text, builtin).map((c) => [c.title, c.number])).toEqual([
      ["第一话 开端", 1],
      ["第2话 继续", 2],
      ["第三话", 3],
    ]);
    // 「1.」式标题里的「二话」不是序号；「第一话题」不是标题。
    const listed = ["11. 开始", "　　内容。", "12. 二话不说", "　　内容。", "第一话题是天气", "　　内容。"].join("\n");
    expect(splitChapters(listed, builtin).map((c) => [c.title, c.number])).toEqual([
      ["11. 开始", 11],
      ["12. 二话不说", 12],
    ]);
  });

  it("does not treat decimals, thousands or times as numbered titles", () => {
    const text = ["1. 开始", "　　收视率出炉！", "3.25%！", "1.4亿！", "1,000人", "13：50左右", "10.6G？", "2：继续", "　　内容。", "3,结尾", "　　内容。"].join("\n");
    expect(splitChapters(text, builtin).map((c) => c.title)).toEqual(["1. 开始", "2：继续", "3,结尾"]);
  });

  it("folds leading text into the manuscript's own 前言 instead of adding a second one", () => {
    const text = ["书名", "作者：某人", "", "前言", "　　这是前言。", "第一章 开端", "　　内容。"].join("\n");
    const split = (t: string) => {
      const chapters = splitChapters(t, builtin);
      const c = chapters[0]!;
      return [chapters.map((ch) => ch.title), new TextDecoder().decode(new TextEncoder().encode(t).subarray(c.byteOffset, c.byteOffset + c.byteLength))];
    };
    expect(split(text)).toEqual([[PREFACE_TITLE, "第一章 开端"], "书名\n作者：某人\n\n前言\n　　这是前言。"]);
    // 开头直接是「前言」时不变。
    expect(split(text.slice(text.indexOf("前言")))).toEqual([[PREFACE_TITLE, "第一章 开端"], "　　这是前言。"]);
  });

  it("does not make a chapter of a bare 正文 marker without body", () => {
    const text = ["书名", "", "正文", "", "第一章 开端", "　　内容。"].join("\n");
    expect(splitChapters(text, builtin).map((c) => c.title)).toEqual([PREFACE_TITLE, "第一章 开端"]);
    expect(splitChapters(text.replace("正文", "正文卷"), builtin).map((c) => c.title)).toEqual([PREFACE_TITLE, "第一章 开端"]);
    // 标记行不交给 AI 复核。
    expect(findCandidateLines(text, builtin).map((c) => c.text)).toEqual(["第一章 开端"]);
    // 「正文」后面有内容时仍是章节。
    expect(splitChapters(["正文", "　　内容。", "第一章 开端", "　　内容。"].join("\n"), builtin).map((c) => c.title)).toEqual(["正文", "第一章 开端"]);
  });

  it("keeps byte offsets correct for multi-byte text and emoji", () => {
    const text = "第一章 开始\n😀中文 mixed ASCII\n\n第二章 结束\n最后一行";
    const chapters = splitChapters(text, builtin);
    expect(chapters.map((c) => readChapter(text, c))).toEqual(["😀中文 mixed ASCII", "最后一行"]);
    const last = chapters.at(-1)!;
    expect(last.byteOffset + last.byteLength).toBe(new TextEncoder().encode(text).length);
  });

  it("does not treat prose sentences as titles", () => {
    const text = "第一章 开始\n一部正在上映的电影，票价三十起步。\n第二章 继续\n内容";
    expect(splitChapters(text, builtin).map((c) => c.title)).toEqual(["第一章 开始", "第二章 继续"]);
  });

  it("does not treat numbered lists or bare Chinese number phrases as titles", () => {
    const text = ["第一章 开始", "1，一项清单", "一部优秀的推理小说是需要逻辑性的：", "正文。"].join("\n");
    expect(splitChapters(text, builtin).map((c) => c.title)).toEqual(["第一章 开始"]);
  });

  it("treats 1. list items inside a 第N章 book as body and offers them to AI review", () => {
    const ch = (n: number) => [`第${n}章 标题${n}`, "　　内容。"];
    const main = Array.from({ length: 30 }, (_, k) => ch(k + 1)).flat();
    const text = [...ch(1), "　　下面是解释：", "1.纪念日是她的回合", "2.清野没打算插手，是母亲的安排", ...main.slice(2)].join("\n");
    expect(splitChapters(text, builtin).map((c) => c.title)).not.toContain("1.纪念日是她的回合");
    expect(splitChapters(text, builtin)).toHaveLength(30);
    const marked = findCandidateLines(text, builtin).filter((c) => c.rule === "body");
    expect(marked.map((c) => [c.text, c.suspicious])).toEqual([["1.纪念日是她的回合", true], ["2.清野没打算插手，是母亲的安排", true]]);
    // 结尾成串、后面没有「第 N 章」的仍是章节；本书正则命中的也保留；只用本书正则时不降级。
    const tail = [...main, "01.【某人】", "　　内容。", "02.【另一人】", "　　内容。"].join("\n");
    expect(splitChapters(tail, builtin).map((c) => c.title).slice(-2)).toEqual(["01.【某人】", "02.【另一人】"]);
    expect(splitChapters(text, { chapterPattern: "^1\\." }).map((c) => c.title)).toContain("1.纪念日是她的回合");
    expect(splitChapters(text, { chapterPattern: "^(第\\d+章|\\d\\.)", chapterPatternMode: "replace" }).map((c) => c.title)).toContain("1.纪念日是她的回合");
    // 「1.」写法不占少数时不降级。
    expect(splitChapters("1. 开始\n内容。\n第2章 继续\n内容。", builtin).map((c) => c.title)).toEqual(["1. 开始", "第2章 继续"]);
  });

  it("treats a non-unit marker joined to text with a comma as a sentence", () => {
    const text = ["第一章 开端", "　　内容。", "第二节是现代文，没有抽背！", "第二部 风起，云涌", "第二章 继续", "　　内容。"].join("\n");
    // 「第二部 风起，云涌」标记后有空格，仍是卷标题。
    expect(splitChapters(text, builtin).map((c) => [c.title, c.volume])).toEqual([["第一章 开端", null], ["第二章 继续", "第二部 风起，云涌"]]);
    // 走章节判断的反例：「第二节 风起，云涌」标记后有空格，仍是标题。
    expect(isChapterTitleLine("第二节 风起，云涌", "章")).toBe(true);
    expect(isChapterTitleLine("第二节是现代文，没有抽背！", "章")).toBe(false);
  });

  it("does not treat 章节 as an inline chapter title", () => {
    const text = "第一章 开始\n第三章节的通关目标已经确定。\n正文。";
    expect(splitChapters(text, builtin).map((c) => c.title)).toEqual(["第一章 开始"]);
  });

  it("does not assign a body chapter number to numbered extras", () => {
    const text = "第一章 开始\n番外：某天的午后\n内容。";
    expect(splitChapters(text, builtin).map((c) => [c.title, c.number])).toEqual([
      ["第一章 开始", 1],
      ["番外：某天的午后", null],
    ]);
  });

  it("treats the whole text as one chapter when no title is found", () => {
    const text = "只有一段文字。\n没有任何章节标题。";
    const chapters = splitChapters(text, builtin);
    expect(chapters).toHaveLength(1);
    expect(chapters[0]!.title).toBe(WHOLE_BOOK_TITLE);
    expect(readChapter(text, chapters[0]!)).toBe(text);
  });

  it("gives empty chapters a zero length", () => {
    const text = "第一章 空\n\n第二章 有\n内容";
    const [empty] = splitChapters(text, builtin);
    expect(empty!.byteLength).toBe(0);
  });

  it("uses only the custom pattern in replace mode", () => {
    const text = "【卷一】\n内容一\n第一章 不算标题\n【卷二】\n内容二";
    const chapters = splitChapters(text, { chapterPattern: "^【卷.+】$", chapterPatternMode: "replace" });
    expect(chapters.map((c) => c.title)).toEqual(["【卷一】", "【卷二】"]);
    expect(readChapter(text, chapters[0]!)).toBe("内容一\n第一章 不算标题");
  });

  it("adds the custom pattern to the built-in rules by default, for short lines only", () => {
    const text = [
      "第一章 开始",
      "正文。",
      "后记：这里提到个人番外的一段很长很长很长很长很长很长很长很长很长很长很长很长的正文说明。",
      "个人番外篇 : 甲",
      "番外正文。",
    ].join("\n");
    const chapters = splitChapters(text, { chapterPattern: "个人番外" });
    expect(chapters.map((c) => c.title)).toEqual(["第一章 开始", "个人番外篇 : 甲"]);
  });

  it("reports invalid custom patterns", () => {
    expect(checkChapterPattern("^第(")).not.toBeNull();
    expect(checkChapterPattern("^第.+章")).toBeNull();
    expect(() => splitChapters("x", { chapterPattern: "(" })).toThrow(/invalid chapter pattern/);
  });

  it("recovers a missing chapter whose unit word is missing or mistyped, inside the number gap only", () => {
    const text = [
      "第一章 甲", "正文。",
      "第二章 乙", "正文。",
      "第三掌 丙", "正文。",
      "第4.丁", "正文。",
      "第五章 戊", "正文。",
      // 不在缺口中的同形行与正文句不是章节。
      "第一 我们先说明一下", "第二天 早上", "第六天，大家都来了", "第6-7章 合并", "第六、七章 合并",
      "第七章 己", "正文。",
    ].join("\n");
    const chapters = splitChapters(text, builtin);
    expect(chapters.map((c) => [c.title, c.number])).toEqual([
      ["第一章 甲", 1],
      ["第二章 乙", 2],
      ["第三掌 丙", 3],
      ["第4.丁", 4],
      ["第五章 戊", 5],
      ["第七章 己", 7],
    ]);
    // 规则找回的章节仍交给 AI 复核。
    expect(findCandidateLines(text, builtin).find((c) => c.text === "第三掌 丙")).toMatchObject({ rule: "chapter", suspicious: true });
    // 标题里另有数字时，序号仍取「第」后的数字；缺口内同一个序号只认第一行。
    const more = ["第二十八章 甲", "正文。", "第二十九 1v1决战", "正文。", "第二十九 又一行", "正文。", "第三十一章 乙", "正文。"].join("\n");
    expect(splitChapters(more, builtin).map((c) => [c.title, c.number])).toEqual([
      ["第二十八章 甲", 28],
      ["第二十九 1v1决战", 29],
      ["第三十一章 乙", 31],
    ]);
  });

  describe("卷", () => {
    it("没有卷的书，章节的卷为 null", () => {
      const chapters = splitChapters("第一章 甲\n正文。\n第二章 乙\n正文。", builtin);
      expect(chapters.map((c) => [c.title, c.volume])).toEqual([
        ["第一章 甲", null],
        ["第二章 乙", null],
      ]);
    });

    it("识别卷标题并把后续章节归入该卷；卷内序号可以重新从 1 开始", () => {
      const text = [
        "第一卷 风起",
        "第一章 甲",
        "甲正文。",
        "第二章 乙",
        "乙正文。",
        "第二卷 云涌",
        "本卷讲的是云涌。",
        "第一章 丙",
        "丙正文。",
      ].join("\n");
      const chapters = splitChapters(text, builtin);
      expect(chapters.map((c) => [c.title, c.number, c.volume])).toEqual([
        ["第一章 甲", 1, "第一卷 风起"],
        ["第二章 乙", 2, "第一卷 风起"],
        // 卷标题后有正文：这段正文作为以卷标题为标题的章节。
        ["第二卷 云涌", null, "第二卷 云涌"],
        ["第一章 丙", 1, "第二卷 云涌"],
      ]);
      expect(readChapter(text, chapters[2]!)).toBe("本卷讲的是云涌。");
      expect(readChapter(text, chapters[0]!)).toBe("甲正文。");
    });

    it("识别「卷三」「上卷」，不把带章节号的行或正文句当作卷", () => {
      const text = ["卷三 归来", "第一章 甲", "正文。", "第一卷 第二章 乙", "正文。", "上卷", "第三章 丙", "第一部电影很好看，我们看完了。"].join("\n");
      const chapters = splitChapters(text, builtin);
      expect(chapters.map((c) => [c.title, c.volume])).toEqual([
        ["第一章 甲", "卷三 归来"],
        ["第一卷 第二章 乙", "卷三 归来"],
        ["第三章 丙", "上卷"],
      ]);
    });

    it("这本书用「卷」作章节单位时，不识别卷", () => {
      const text = ["第一卷 甲", "正文。", "第二卷 乙", "正文。", "第三卷 丙", "正文。"].join("\n");
      expect(splitChapters(text, builtin).map((c) => [c.title, c.volume])).toEqual([
        ["第一卷 甲", null],
        ["第二卷 乙", null],
        ["第三卷 丙", null],
      ]);
    });

    it("「第N集」下分「第N章」时，集是卷；用「集」作章节单位的书，集仍是章节", () => {
      const text = ["第一集 风起", "　　本集提要。", "第一章 甲", "正文。", "第二章 乙", "正文。", "第二集 云涌", "第一章 丙", "正文。", "第一集团军开了过来，我们退了。"].join("\n");
      expect(splitChapters(text, builtin).map((c) => [c.title, c.number, c.volume])).toEqual([
        ["第一集 风起", null, "第一集 风起"],
        ["第一章 甲", 1, "第一集 风起"],
        ["第二章 乙", 2, "第一集 风起"],
        ["第一章 丙", 1, "第二集 云涌"],
      ]);
      const episodes = ["第一集 甲", "正文。", "第二集 乙", "正文。", "第三集 丙", "正文。"].join("\n");
      expect(splitChapters(episodes, builtin).map((c) => [c.title, c.volume])).toEqual([
        ["第一集 甲", null],
        ["第二集 乙", null],
        ["第三集 丙", null],
      ]);
      // 不带句末标点的正文行靠「集」后的边界挡住，不成为卷。
      const unpunctuated = ["第一章 甲", "正文。", "第一集团军开了过来", "第二章 乙", "正文。"].join("\n");
      expect(splitChapters(unpunctuated, builtin).map((c) => c.volume)).not.toContain("第一集团军开了过来");
    });

    it("以数字符号编号的短行在章节之间是卷，连续成串的是正文列表并交给 AI 复核", () => {
      const text = [
        "卷一 风起",
        "第一章 甲",
        "正文。",
        "〇② 云涌，见分晓！",
        "第二章 乙",
        "正文。",
        "❸ 归来",
        "第三章 丙",
        "正文。",
        "① 列表一",
        "② 列表二！",
        "第四章 丁",
        "正文。",
        "第五章 戊",
        "正文。",
        "③ 文末注释",
      ].join("\n");
      expect(splitChapters(text, builtin).map((c) => [c.title, c.volume])).toEqual([
        ["第一章 甲", "卷一 风起"],
        ["第二章 乙", "〇② 云涌，见分晓！"],
        ["第三章 丙", "❸ 归来"],
        ["第四章 丁", "❸ 归来"],
        ["第五章 戊", "❸ 归来"],
      ]);
      const lists = findCandidateLines(text, builtin).filter((c) => c.text.startsWith("①") || c.text.startsWith("②"));
      expect(lists.map((c) => [c.text, c.rule, c.suspicious])).toEqual([
        ["① 列表一", "body", true],
        ["② 列表二！", "body", true],
      ]);
      // 最后一章正文里的注释不是卷，交给 AI 复核。
      expect(findCandidateLines(text, builtin).find((c) => c.text === "③ 文末注释")).toMatchObject({ rule: "body", suspicious: true });
      // 只有一行在章节之间、其余连成列表时，不足两卷，不识别。
      const lone = ["第一章 甲", "正文。", "① 说明", "第二章 乙", "正文。", "② 列表一", "③ 列表二", "第三章 丙", "正文。", "第四章 丁", "正文。"].join("\n");
      expect(splitChapters(lone, builtin).map((c) => c.volume)).toEqual([null, null, null, null]);
    });
  });

  it("作者公告单独成章、不带序号；标记不是章节单位的句子不是标题", () => {
    const text = [
      "第一章 开幕",
      "　　正文。",
      "第二章 梦",
      "　　（第一部完）",
      "第一部总结与请假（求月票）",
      "　　感谢大家。",
      "第五卷卷末总结",
      "　　感谢大家。",
      "第六部部末感言",
      "　　感谢大家。",
      "第二部 远行人",
      "第一章 新生",
      "第一幕依旧是那个狭小的房间。",
      "第二部，我还没想好主角和切入，大概是：",
      "第二章 尾声",
      "完本感言!",
      "　　谢谢。",
      "完结感言！",
      "　　谢谢。",
    ].join("\n");
    expect(splitChapters(text, builtin).map((c) => [c.title, c.number, c.volume])).toEqual([
      ["第一章 开幕", 1, null],
      ["第二章 梦", 2, null],
      ["第一部总结与请假（求月票）", null, null],
      ["第五卷卷末总结", null, null],
      ["第六部部末感言", null, null],
      ["第一章 新生", 1, "第二部 远行人"],
      ["第二章 尾声", 2, "第二部 远行人"],
      ["完本感言!", null, "第二部 远行人"],
      ["完结感言！", null, "第二部 远行人"],
    ]);
  });

  it("像公告的正文句仍是正文", () => {
    const text = ["第一章 甲", "第一部总结起来，就是一个字：惨。", "第一卷总结了他的一生，他很满意。", "第五卷卷末总结了前情，他很满意。", "他发表了获奖感言"].join("\n");
    expect(splitChapters(text, builtin).map((c) => c.title)).toEqual(["第一章 甲"]);
  });
});
