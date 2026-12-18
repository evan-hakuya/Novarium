# Import samples

Real novels used to check chapter rules (`packages/core/src/split.ts`, `packages/core/src/vendor/novel-processor/regex.ts`, `packages/core/src/line-review.ts`). They are copyrighted: they stay on the owner's machine and never enter the repo, a PR, an issue or a log.

- **Folder**: `/Users/hakuya/Downloads/Documents/小说样本` (about 50 books in UTF-8, UTF-8 with BOM and GBK, some with CRLF line ends).
- **Baseline**: `baseline.json` in the same folder: per book, the counts below and every chapter as `标题 | 序号 | 卷`, with author notices prefixed `作者公告 `.
- **Codes**: `samples-map.json` in the same folder maps each sample code (`S01`…) to its file name and title; `redact-map.json` maps titles, short names and authors to codes. Both stay in the folder. When the owner adds books, give them the next codes in both files before running the eval.

## Keep samples anonymous

The repo is public. In the repo, issues, PRs, comments and commit messages:

- Refer to a sample by its code only (`S45`), never by its title, short name, author, file name or source site.
- Do not quote chapter or volume titles from a sample; describe their shape instead (「第N卷卷末总结」, 「第7⑨章 …」).
- Test data uses made-up titles and authors.
- Before posting, check the text against `redact-map.json`.

## Run

```sh
NOVARIUM_SAMPLES=/Users/hakuya/Downloads/Documents/小说样本 pnpm --filter @novarium/core eval
```

It processes every `.txt` with the default options in about 10 seconds, prints one row per book, keyed by its sample code (chapters, notices, volumes, outOfOrder, missing, duplicate, numberTypo, sectionReset, suspicious), and marks changed counts `旧→新`. A book without a code shows `（未编号）` and its file name; give it a code before sharing the output. Under each changed book it lists chapters that disappeared (`-`) or appeared (`+`), up to 30 lines: these are the real titles, read them locally and never paste them. Books missing from the folder are listed too. The last line counts books whose counts or titles differ. When `NOVARIUM_SAMPLES` is unset or the folder does not exist, the sample test is skipped.

Add `UPDATE_BASELINE=1` to write the current result as the new baseline.

## EPUB samples

Five EPUBs sit in the `epub/` subfolder (S50–S54; `samples-map.json` paths start with `epub/`). The eval above reads only `.txt`. Converted with `convertEpub` (`packages/core/src/epub.ts`, default TOC mode) on 2026-12-18, each in 60–200 ms on Node:

| Sample | TOC | Chapters from TOC | Volumes | Image lines | Description | Cover |
|---|---|---|---|---|---|---|
| S50 | NCX, 1 level | 218 | 0 | 1 | – | yes |
| S51 | NCX, 2 levels | 1005 | 6 | 1 | yes | yes |
| S52 | NCX, 2 levels | 269 | 7 | 313 | – | yes |
| S53 | NCX, 2 levels, `<br>` in headings | 1188 | 9 | 2353 | – | yes |
| S54 | EPUB3 nav, 2 levels | 857 | 6 | 1180 | yes | yes |

S52–S54 have Duokan footnotes (65, 14 and 20 references; one S53 reference points to a note missing from the book, so 13 notes come out). Since #365 the reference images are not image lines, and the table counts are from then. S53 puts a decorative image before every chapter heading, which is why its image-line count exceeds its chapter count. A heading after such images still counts as the TOC title line instead of being repeated. Front matter (cover, gallery, introduction pages) shows up as chapters, as ADR 0010 intends.

## When changing a chapter rule

1. Run the eval on `main` first; it must report `0 本与基线不同`. If not, update the baseline on `main` before you start.
2. Make the change and run the eval again. Read every `-`/`+` line: each one is either the bug you meant to fix or a regression.
3. Put the count table and a summary of the title changes in the PR's Evidence. The table shows codes; describe title changes by shape and count, never quote titles or body text.
4. After the merge, run with `UPDATE_BASELINE=1` on `main`.

A rule that only fixes one sample and adds `+`/`-` lines elsewhere is overfitting. Prefer structural signals (numbering, position, chapter length) to new word lists, and leave semantic calls to AI review (ADR 0007).
