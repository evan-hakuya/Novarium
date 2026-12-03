import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, RefreshCw } from "lucide-react";
import { describeError, formatBytes } from "@/api/books";
import { fetchUsage, LIMITS_AS_OF, PRICING_URL, saveUsagePlan, usageMeters, usageQueryKey, type Meter, type Usage, type UsagePlan } from "@/api/usage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const plans: { value: UsagePlan; label: string }[] = [
  { value: "free", label: "免费版" },
  { value: "paid", label: "付费版" },
];

const format = (m: Meter, n: number) => (m.unit === "bytes" ? formatBytes(n) : n.toLocaleString("zh-CN"));

/** 设置页的「用量」：存储占用与 Cloudflare 账户的调用量，对照所选层级的额度。 */
export function UsageCard() {
  const queryClient = useQueryClient();
  // 每次打开设置页都重新查询：账户分析本身就有几分钟延迟，不再缓存。
  const usage = useQuery({ queryKey: usageQueryKey, queryFn: fetchUsage, staleTime: 0, gcTime: 0 });
  const plan = useMutation({
    mutationFn: saveUsagePlan,
    onSuccess: (next) => queryClient.setQueryData<Usage>(usageQueryKey, (prev) => prev && { ...prev, plan: next }),
  });
  const data = usage.data;
  const cloudflare = data?.runtime === "cloudflare";

  return (
    <Card>
      <CardHeader>
        <CardTitle>用量</CardTitle>
        <CardDescription>
          存储只算本书库的文件。{data?.runtime === "node" ? "AI 用量" : "调用量"}来自 Cloudflare 账户分析，按整个账户统计（免费额度也按账户计算），有几分钟延迟。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Cloudflare 层级" className="inline-flex rounded-md border p-0.5">
            {plans.map((p) => (
              <button
                key={p.value}
                type="button"
                aria-pressed={data?.plan === p.value}
                disabled={!data || plan.isPending}
                onClick={() => data?.plan !== p.value && plan.mutate(p.value)}
                className={cn(
                  "rounded-sm px-3 py-1 text-sm transition-colors disabled:opacity-50",
                  data?.plan === p.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Button variant="outline" size="sm" disabled={usage.isFetching} onClick={() => void usage.refetch()}>
            <RefreshCw className={cn(usage.isFetching && "animate-spin")} aria-hidden />
            刷新
          </Button>
          {plan.isError && (
            <span role="alert" className="text-sm text-destructive">
              {describeError(plan.error)}
            </span>
          )}
        </div>
        {usage.isError && (
          <p role="alert" className="text-sm text-destructive">
            {describeError(usage.error)}
          </p>
        )}
        {!data && usage.isPending && <p className="text-sm text-muted-foreground">加载中</p>}
        {data && (
          <ul className="flex flex-col gap-3">
            {usageMeters(data, data.plan).map((m) => (
              <MeterRow key={m.label} meter={m} />
            ))}
          </ul>
        )}
        {data && !data.analytics.configured && (
          <p className="text-sm text-muted-foreground">
            要查看{cloudflare ? " AI、D1、Workers 与 R2 的调用量" : " Workers AI 的用量"}，请设置{" "}
            <code>CLOUDFLARE_ACCOUNT_ID</code> 与 <code>CLOUDFLARE_ANALYTICS_TOKEN</code>（只需 Account Analytics 读取权限），见 README。
          </p>
        )}
        {data?.analytics.error && <p className="text-sm text-destructive">账户分析查询失败：{data.analytics.error}</p>}
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            额度按 Cloudflare 官方文档整理（{LIMITS_AS_OF}），可能不是最新数据，请以
            <a href={PRICING_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
              官方文档
            </a>
            为准。
          </span>
        </p>
      </CardContent>
    </Card>
  );
}

function MeterRow({ meter }: { meter: Meter }) {
  const ratio = meter.limit ? meter.used / meter.limit : null;
  const high = ratio !== null && ratio >= 0.8;
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-medium">{meter.label}</span>
        <span className={cn("tabular-nums", high ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
          {format(meter, meter.used)}
          {meter.limit !== null && ` / ${format(meter, meter.limit)}`}
        </span>
      </div>
      {ratio !== null && (
        <div
          role="meter"
          aria-label={meter.label}
          aria-valuemin={0}
          aria-valuemax={meter.limit!}
          aria-valuenow={Math.min(meter.used, meter.limit!)}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div
            className={cn("h-full rounded-full", high ? "bg-amber-500" : "bg-primary")}
            style={{ width: `${Math.min(100, Math.max(ratio * 100, meter.used > 0 ? 1 : 0))}%` }}
          />
        </div>
      )}
      <span className="text-xs text-muted-foreground">{meter.note}</span>
    </li>
  );
}
