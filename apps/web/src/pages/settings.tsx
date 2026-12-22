import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProcessOptions } from "@novarium/core";
import { describeError } from "@/api/books";
import { fetchDefaultProcessOptions, processOptionsQueryKey, saveDefaultProcessOptions } from "@/api/settings";
import { AiSettingsCard } from "@/components/ai-settings-card";
import { BackupCard } from "@/components/backup-card";
import { CleaningStepsForm, STEPS } from "@/components/process-options-form";
import { ScrapeSettingsCard } from "@/components/scrape-settings-card";
import { UsageCard } from "@/components/usage-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const pickSteps = (options: ProcessOptions) => ({
  ...Object.fromEntries(STEPS.map((s) => [s.key, options[s.key]])),
  specialStart: options.specialStart,
});

export function SettingsPage() {
  const queryClient = useQueryClient();
  const saved = useQuery({ queryKey: processOptionsQueryKey, queryFn: fetchDefaultProcessOptions });
  const [draft, setDraft] = useState<ProcessOptions | null>(null);
  const [wordsText, setWordsText] = useState("");
  const [stepsDone, setStepsDone] = useState(false);
  const [filterDone, setFilterDone] = useState(false);

  useEffect(() => {
    if (saved.data && !draft) {
      setDraft(saved.data);
      setWordsText(saved.data.filterWords.join("\n"));
    }
  }, [saved.data, draft]);

  const saveSteps = useMutation({
    mutationFn: saveDefaultProcessOptions,
    onSuccess: (options) => {
      queryClient.setQueryData(processOptionsQueryKey, options);
      setDraft((prev) => (prev ? { ...prev, ...pickSteps(options) } : options));
      setStepsDone(true);
    },
  });
  const saveFilter = useMutation({
    mutationFn: saveDefaultProcessOptions,
    onSuccess: (options) => {
      queryClient.setQueryData(processOptionsQueryKey, options);
      setDraft((prev) =>
        prev ? { ...prev, filterWords: options.filterWords, filterMaxLineLength: options.filterMaxLineLength } : options,
      );
      setWordsText(options.filterWords.join("\n"));
      setFilterDone(true);
    },
  });

  // 读到过一次就一直显示表单：后台刷新失败时不能卸载正在备份的卡片。
  if (!draft) {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">设置</h1>
        {saved.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{describeError(saved.error)}</span>
            <Button size="xs" variant="outline" disabled={saved.isFetching} onClick={() => void saved.refetch()}>
              重试
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">加载中</p>
        )}
      </div>
    );
  }

  const update = (next: ProcessOptions) => {
    setDraft(next);
    setStepsDone(false);
  };
  const words = wordsText.split("\n").map((w) => w.trim()).filter(Boolean);
  const persisted = saved.data!;
  const stepsDirty =
    STEPS.some((s) => draft[s.key] !== persisted[s.key]) || draft.specialStart !== persisted.specialStart;
  const filterDirty =
    draft.filterMaxLineLength !== persisted.filterMaxLineLength ||
    words.length !== persisted.filterWords.length ||
    words.some((word, index) => word !== persisted.filterWords[index]);
  const saving = saveSteps.isPending || saveFilter.isPending;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">设置</h1>
      <Card>
        <CardHeader>
          <CardTitle>默认整理选项</CardTitle>
          <CardDescription>新导入的书以这些选项开始整理。导入预览中可以为单本书调整。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <CleaningStepsForm value={draft} onChange={update} disabled={saving} />
          <div className="flex items-center gap-3">
            <Button
              disabled={saving || !stepsDirty}
              onClick={() =>
                saveSteps.mutate({
                  ...persisted,
                  ...pickSteps(draft),
                })
              }
            >
              {saveSteps.isPending ? "保存中…" : "保存"}
            </Button>
            {stepsDone && <span className="text-sm text-muted-foreground">已保存</span>}
            {saveSteps.isError && <span className="text-sm text-destructive">{describeError(saveSteps.error)}</span>}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>过滤词表</CardTitle>
          <CardDescription>全书库共用。整理时删除含过滤词的行，用来去掉广告、网址等杂质。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="filter-words">过滤词（每行一个）</Label>
            <Textarea
              id="filter-words"
              rows={8}
              value={wordsText}
              disabled={saving}
              placeholder={"例如：\n请牢记收藏\n最新最快无防盗"}
              onChange={(e) => {
                setWordsText(e.target.value);
                setFilterDone(false);
              }}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="filter-max">过滤阈值（字）</Label>
            <Input
              id="filter-max"
              type="number"
              min={0}
              className="max-w-60"
              value={draft.filterMaxLineLength}
              disabled={saving}
              onChange={(e) => {
                setDraft({ ...draft, filterMaxLineLength: Math.max(0, Math.floor(Number(e.target.value) || 0)) });
                setFilterDone(false);
              }}
            />
            <span className="text-xs text-muted-foreground">
              只删除不超过这个长度的行，避免误删含过滤词的正文段落。0 表示不限长度。
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Button
              disabled={saving || !filterDirty}
              onClick={() =>
                saveFilter.mutate({
                  ...persisted,
                  filterWords: words,
                  filterMaxLineLength: draft.filterMaxLineLength,
                })
              }
            >
              {saveFilter.isPending ? "保存中…" : "保存"}
            </Button>
            {filterDone && <span className="text-sm text-muted-foreground">已保存</span>}
            {saveFilter.isError && <span className="text-sm text-destructive">{describeError(saveFilter.error)}</span>}
          </div>
        </CardContent>
      </Card>
      <AiSettingsCard />
      <ScrapeSettingsCard />
      <BackupCard
        onSettingsRestored={(options) => {
          queryClient.setQueryData(processOptionsQueryKey, options);
          setDraft(options);
          setWordsText(options.filterWords.join("\n"));
          setStepsDone(false);
          setFilterDone(false);
        }}
      />
      <UsageCard />
    </div>
  );
}
