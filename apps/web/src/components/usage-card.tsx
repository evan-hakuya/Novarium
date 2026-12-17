import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChartBarBig, ChartPie, ExternalLink, Info, RefreshCw } from "lucide-react";
import { describeError, formatBytes } from "@/api/books";
import {
  ANALYTICS_TOKEN_URL,
  fetchUsage,
  LIMITS_AS_OF,
  PRICING_URL,
  saveUsagePlan,
  usageGroups,
  usageQueryKey,
  workerSettingsUrl,
  type Meter,
  type Usage,
  type UsagePlan,
} from "@/api/usage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";

const plans: { value: UsagePlan; label: string }[] = [
  { value: "free", label: "免费版" },
  { value: "paid", label: "付费版" },
];

const format = (m: Meter, n: number) => (m.unit === "bytes" ? formatBytes(n) : n.toLocaleString("zh-CN"));

type View = "bars" | "rings";
const VIEW_KEY = "novarium.usage.view";
const views: { value: View; label: ReactNode }[] = [
  { value: "bars", label: <><ChartBarBig aria-hidden />条形</> },
  { value: "rings", label: <><ChartPie aria-hidden />圆环</> },
];

/** 设置页的「用量」：存储占用与 Cloudflare 账户的调用量，对照所选层级的额度。 */
export function UsageCard() {
  const queryClient = useQueryClient();
  // 只在打开设置页和点「刷新」时查询：每次查询都要列出 R2 对象、查账户分析与 DaoSearch，账户分析本身也有几分钟延迟。
  const usage = useQuery({
    queryKey: usageQueryKey,
    queryFn: fetchUsage,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const plan = useMutation({
    mutationFn: saveUsagePlan,
    onSuccess: (next) => queryClient.setQueryData<Usage>(usageQueryKey, (prev) => prev && { ...prev, plan: next }),
  });
  const data = usage.data;
  const cloudflare = data?.runtime === "cloudflare";
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "rings" ? "rings" : "bars";
    } catch {
      return "bars"; // 浏览器禁用存储时用默认样式。
    }
  });
  const chooseView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // 存不下时只在本次页面生效。
    }
  };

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
          <Segmented
            label="Cloudflare 层级"
            options={plans}
            value={data?.plan}
            onChange={(next) => plan.mutate(next)}
            disabled={!data || plan.isPending}
          />
          <Button variant="outline" size="sm" disabled={usage.isFetching} onClick={() => void usage.refetch()}>
            <RefreshCw className={cn(usage.isFetching && "animate-spin")} aria-hidden />
            刷新
          </Button>
          {plan.isError && (
            <span role="alert" className="text-sm text-destructive">
              {describeError(plan.error)}
            </span>
          )}
          <div className="ml-auto">
            <Segmented label="显示样式" options={views} value={view} onChange={chooseView} />
          </div>
        </div>
        {usage.isError && (
          <p role="alert" className="text-sm text-destructive">
            {describeError(usage.error)}
          </p>
        )}
        {!data && usage.isPending && <p className="text-sm text-muted-foreground">加载中</p>}
        {data && (
          // 圆环视图里各组并排，放不下再换行，用满横向空间。
          <div className={view === "rings" ? "flex flex-wrap gap-x-10 gap-y-6" : "flex flex-col gap-5"}>
            {usageGroups(data, data.plan).map((group, i) => (
              <section key={group.title} aria-labelledby={`usage-group-${i}`} className="flex flex-col gap-2">
                <h3 id={`usage-group-${i}`} className="border-b pb-1 text-sm font-semibold">
                  {group.title}
                </h3>
                {group.error && <p className="text-sm text-destructive">查询失败：{group.error}</p>}
                {group.meters.length > 0 && view === "rings" && (
                  <ul className="flex flex-wrap gap-4">
                    {group.meters.map((m) => (
                      <MeterRing key={m.label} meter={m} />
                    ))}
                  </ul>
                )}
                {group.meters.length > 0 && view === "bars" && (
                  <ul className="flex flex-col gap-3">
                    {group.meters.map((m) => (
                      <MeterRow key={m.label} meter={m} />
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        )}
        {data && !data.analytics.configured && <TokenGuide cloudflare={cloudflare} />}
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

/** 控制台外链的样式，AI 设置卡的引导也用。 */
export const linkClass = "inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2";

/** 没有配置分析令牌时的两步引导。Cloudflare 控制台不支持用链接预填变量，所以第二步写明要填什么。 */
function TokenGuide({ cloudflare }: { cloudflare: boolean }) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed p-3 text-sm text-muted-foreground">
      <p>
        要查看{cloudflare ? " Workers AI、D1、Workers 与 R2 的调用量" : " Workers AI 的用量"}，需要一个只读的账户分析令牌：
      </p>
      <ol className="flex list-decimal flex-col gap-2 pl-5">
        <li>
          <a href={ANALYTICS_TOKEN_URL} target="_blank" rel="noreferrer" className={linkClass}>
            创建令牌
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
          ：名称与「帐户分析：读取」权限已预填，确认后点「创建令牌」，复制令牌。
        </li>
        {cloudflare ? (
          <li>
            <a href={workerSettingsUrl(location.hostname)} target="_blank" rel="noreferrer" className={linkClass}>
              打开 Worker 设置
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
            ：在「变量和机密」中添加两个「密钥」类型的变量，保存后刷新本页。
            <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
              <li>
                <code>CLOUDFLARE_ANALYTICS_TOKEN</code>：上一步复制的令牌。
              </li>
              <li>
                <code>CLOUDFLARE_ACCOUNT_ID</code>：浏览器地址栏中 <code>dash.cloudflare.com/</code> 后面的 32 位 ID。
              </li>
            </ul>
          </li>
        ) : (
          <li>
            在 <code>.env</code> 中加入下面两行，再运行 <code>docker compose up -d</code>。账户 ID 是控制台地址栏中{" "}
            <code>dash.cloudflare.com/</code> 后面的 32 位 ID。
            <pre className="mt-1 overflow-x-auto rounded bg-muted px-2 py-1 text-xs text-foreground">
              {"CLOUDFLARE_ACCOUNT_ID=\nCLOUDFLARE_ANALYTICS_TOKEN="}
            </pre>
          </li>
        )}
      </ol>
    </div>
  );
}

/** 条形与圆环共用：占比、是否超过 80%、画出的比例（用过就至少 1%），以及 meter 的无障碍属性。 */
function meterFill(meter: Meter) {
  const ratio = meter.limit ? meter.used / meter.limit : null;
  return {
    ratio,
    high: ratio !== null && ratio >= 0.8,
    shown: ratio === null ? 0 : Math.min(1, Math.max(ratio, meter.used > 0 ? 0.01 : 0)),
    aria:
      ratio === null
        ? {}
        : {
            role: "meter",
            "aria-label": meter.label,
            "aria-valuemin": 0,
            "aria-valuemax": meter.limit!,
            "aria-valuenow": Math.min(meter.used, meter.limit!),
          },
  };
}

function MeterRow({ meter }: { meter: Meter }) {
  const { ratio, high, shown, aria } = meterFill(meter);
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span>{meter.label}</span>
        <span className={cn("tabular-nums", high ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
          {format(meter, meter.used)}
          {meter.limit !== null && ` / ${format(meter, meter.limit)}`}
        </span>
      </div>
      {ratio !== null && (
        <div {...aria} className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn("h-full rounded-full", high ? "bg-amber-500" : "bg-primary")}
            style={{ width: `${shown * 100}%` }}
          />
        </div>
      )}
      <span className="text-xs text-muted-foreground">{meter.note}</span>
    </li>
  );
}

const RADIUS = 34;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** 圆环里的百分比；很小但不是 0 时写「<1%」，免得看起来像没用过。 */
const percentText = (ratio: number) => (ratio > 0 && ratio < 0.01 ? "<1%" : `${Math.round(ratio * 100)}%`);

function MeterRing({ meter }: { meter: Meter }) {
  const { ratio, high, shown, aria } = meterFill(meter);
  return (
    <li className="flex w-32 flex-col items-center gap-1.5 text-center">
      <div {...aria} className="relative size-24">
        <svg viewBox="0 0 80 80" className="size-full -rotate-90" aria-hidden>
          <circle cx="40" cy="40" r={RADIUS} fill="none" strokeWidth="7" className="stroke-muted" />
          {shown > 0 && (
            <circle
              cx="40"
              cy="40"
              r={RADIUS}
              fill="none"
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={`${shown * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
              className={high ? "stroke-amber-500" : "stroke-primary"}
            />
          )}
        </svg>
        <span
          className={cn(
            "absolute inset-0 flex items-center justify-center font-semibold tabular-nums",
            ratio === null ? "px-2 text-xs" : "text-base",
            high && "text-amber-700 dark:text-amber-400",
          )}
        >
          {ratio === null ? format(meter, meter.used) : percentText(ratio)}
        </span>
      </div>
      <span className="text-sm font-medium">{meter.label}</span>
      {meter.limit !== null && (
        <span className="text-xs tabular-nums text-muted-foreground">
          {format(meter, meter.used)} / {format(meter, meter.limit)}
        </span>
      )}
      <span className="text-xs text-muted-foreground">{meter.note}</span>
    </li>
  );
}
