# novel-processor 移植代码

本目录的代码移植自 [rockbenben/novel-processor](https://github.com/rockbenben/novel-processor)，
参考提交 `a968635`（2026-10-29），许可证为 MIT，原文见同目录的 `LICENSE`。

| 本目录文件 | 上游文件 | 改动 |
|---|---|---|
| `regex.ts` | `src/app/utils/regex.ts` | 加文件头；作者公告标题（`NOTICE_TITLE`，从 `../../notice-words` 导入）、章节单位识别等本地规则；数字标题正则排除小数、千分位与时间（#123）；标记不是本书单位、紧接汉字且含逗号的「第 N 节…」行是正文句（#125）；`detectChapterUnit` 中一处下标取值加非空断言（#132） |
| `text.ts` | `src/app/utils/textUtils.ts` | 只保留整理所需的函数 |
| `encoding.ts` | `src/app/utils/encoding.ts` | 输入改为 `Uint8Array`；去掉浏览器专属的 `lazyImport` 与 `readTextFile`；适配 jschardet 4 的类型 |
| `novel.ts` | `src/app/[locale]/novelUtils.ts` | 改为本目录内导入；删除 `reorderChaptersByTitle`（Novarium 不自动重排章节）；`chineseNumeralToNumber`、`romanToInt`、`extractChapterOrder` 移到 `order.ts`，这里原样导出；`collapseDuplicateChapterTitles` 加 `protect` 参数、选项加 `isProtectedLine`：EPUB 的目录标题行与插图行合并重复标题时不删（ADR 0010）；智能分段判断上一行结尾时去掉行尾的注脚（`TRAILING_NOTES`，从 `../../note` 导入，#365） |
| `order.ts` | `src/app/[locale]/novelUtils.ts` 中同名的三个函数 | 从 `novel.ts` 拆出（#132）：服务端检查章节序号时只引入它与 `regex.ts`，二者按 `noUncheckedIndexedAccess` 编译，只在下标取值处加了非空断言 |

除上表外，代码与上游保持一致，便于同步。为此本包关闭了 `noUncheckedIndexedAccess`；服务端（开启该选项）引入的 `order.ts` 与 `regex.ts` 例外，见上表。
同步上游时，先对比上表中的上游文件。
