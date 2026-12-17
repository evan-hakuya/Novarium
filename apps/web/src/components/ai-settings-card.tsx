import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, CircleCheck, CircleX, ExternalLink } from "lucide-react";
import { aiFailureReason, aiStatusQueryKey, checkAi, fetchAiStatus, saveAiSettings, type AiProvider, type AiStatus } from "@/api/ai";
import { describeError } from "@/api/books";
import { fetchHealth } from "@/api/health";
import { workerSettingsUrl } from "@/api/usage";
import { linkClass } from "@/components/usage-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Tip } from "@/components/ui/tooltip";

/** Vercel 官方的控制台跳转链接（docs/agents/workers-ai.md）。 */
const GATEWAY_KEYS_URL = "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys";
const GATEWAY_URL = "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway&title=Go+to+AI+Gateway";
/** Cloudflare「API 令牌模板链接」：预填名称与 Workers AI 读取、编辑权限。 */
const WORKERS_AI_TOKEN_URL =
  "https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=" +
  encodeURIComponent(JSON.stringify([{ key: "workers_ai", type: "read" }, { key: "workers_ai", type: "edit" }])) +
  "&name=" +
  encodeURIComponent("Novarium Workers AI");

const PROVIDERS: AiProvider[] = ["workers-ai", "vercel"];
const NAMES: Record<AiProvider, string> = { "workers-ai": "Cloudflare Workers AI", vercel: "Vercel AI Gateway" };
// 目前每项功能每个服务商只适配一个模型；没有某项功能的服务商不写。
const MODELS: Record<AiProvider, { metadata?: string; lines: string }> = {
  "workers-ai": { metadata: "clairic", lines: "clef-2" },
  vercel: { lines: "Liquid d1.3 Ultra" },
};
const FEATURES = { metadata: "元数据识别", lines: "章节复核" } as const;
type Feature = keyof typeof FEATURES;
const FEATURE_KEYS = Object.keys(FEATURES) as Feature[];

const selectClass = "h-8 min-w-0 rounded-lg border bg-transparent px-2 text-sm text-foreground disabled:opacity-60 pointer-coarse:h-11 dark:bg-input/30";

const configured = (s: AiStatus, id: AiProvider) => (id === "vercel" ? s.gateway : s.mode !== null);

/** 不能选的下拉框：禁用的控件不触发鼠标事件，所以由外层可聚焦的 span 接住悬停与聚焦，显示原因。 */
function LockedSelect({ tip, label, className, children, ...rest }: { tip: string; label: string } & React.ComponentProps<"select">) {
  return (
    <Tip text={tip}>
      <span tabIndex={0} role="group" aria-label={label} className="inline-flex w-fit max-w-full rounded-lg focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <select {...rest} disabled className={`${className} pointer-events-none`}>
          {children}
        </select>
      </span>
    </Tip>
  );
}

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={linkClass}>
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  );
}

const code = (text: string) => <pre className="mt-1 overflow-x-auto rounded bg-muted px-2 py-1 text-xs text-foreground">{text}</pre>;

/** 未配置时的设置步骤。Cloudflare 部署的 Workers AI 来自 wrangler 的 ai 绑定，不用令牌。 */
function Guide({ id, cloudflare }: { id: AiProvider; cloudflare: boolean }) {
  return (
    <div className="rounded-md border border-dashed p-3 text-muted-foreground">
      {id === "vercel" ? (
        <ol className="flex list-decimal flex-col gap-2 pl-5">
          <li>
            <Ext href={GATEWAY_KEYS_URL}>创建 API key</Ext>，复制 key。账户需先绑卡，不扣费。
          </li>
          {cloudflare ? (
            <li>
              <Ext href={workerSettingsUrl(location.hostname)}>打开 Worker 设置</Ext>，添加密钥 <code>AI_GATEWAY_API_KEY</code>。
            </li>
          ) : (
            <li>
              写入 <code>.env</code>，重启容器。{code("AI_GATEWAY_API_KEY=")}
            </li>
          )}
        </ol>
      ) : cloudflare ? (
        <p>
          在 <code>wrangler.jsonc</code> 加上 <code>ai</code> 绑定，重新部署。
        </p>
      ) : (
        <ol className="flex list-decimal flex-col gap-2 pl-5">
          <li>
            <Ext href={WORKERS_AI_TOKEN_URL}>创建 API 令牌</Ext>，权限选 Workers AI 读取和编辑。
          </li>
          <li>
            写入 <code>.env</code>，重启容器。账户 ID 在控制台网址里。{code("WORKERS_AI_ACCOUNT_ID=\nWORKERS_AI_TOKEN=")}
          </li>
        </ol>
      )}
    </div>
  );
}

/** 一个服务商的手风琴卡片：收起时显示名称与状态，展开后是说明、调用方式、模型与测试连接，或设置步骤。 */
function ProviderCard({ id, status, cloudflare }: { id: AiProvider; status: AiStatus; cloudflare: boolean }) {
  const ready = configured(status, id);
  const check = useMutation({ mutationFn: () => checkAi(id) });
  const method =
    id === "workers-ai"
      ? status.mode === "binding"
        ? "Workers AI 绑定"
        : "环境变量（REST 接口）"
      : cloudflare
        ? "Worker 密钥（API key）"
        : "环境变量（API key）";
  return (
    // 都没配置时展开设置步骤；其余默认收起。
    <details open={!status.configured} className="group rounded-lg border">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
        <span className="font-medium">{NAMES[id]}</span>
        <Badge variant={ready ? "secondary" : "outline"}>{ready ? "已配置" : "未配置"}</Badge>
      </summary>
      <div className="flex flex-col gap-3 border-t px-3 py-3 text-sm">
        <p className="text-muted-foreground">{id === "workers-ai" ? "每天 10,000 Neurons 免费，UTC 0 点清零。" : "每月 $5 免费，每分钟最多 5 次请求。"}</p>
        {ready ? (
          <>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
              <dt className="text-muted-foreground">调用方式</dt>
              <dd>{method}</dd>
              {FEATURE_KEYS.filter((f) => MODELS[id][f]).map((f) => (
                <div key={f} className="contents">
                  <dt className="text-muted-foreground">{FEATURES[f]}模型</dt>
                  <dd>
                    {/* 保留下拉框：以后适配新模型时直接加选项。 */}
                    <LockedSelect tip={`暂时只支持 ${MODELS[id][f]}`} label={`${NAMES[id]}的${FEATURES[f]}模型`} className={selectClass} value={MODELS[id][f]} aria-label={`${NAMES[id]}的${FEATURES[f]}模型`}>
                      <option>{MODELS[id][f]}</option>
                    </LockedSelect>
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" size="sm" className="pointer-coarse:min-h-11" disabled={check.isPending} onClick={() => check.mutate()}>
                {check.isPending ? "测试中…" : "测试连接"}
              </Button>
              <span role="status" className="contents">
                {check.isSuccess && (
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <CircleCheck className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />
                    连接正常
                  </span>
                )}
                {check.isError && (
                  <span className="inline-flex items-center gap-1 text-destructive">
                    <CircleX className="size-4" aria-hidden />
                    连接失败：{aiFailureReason(check.error)}
                  </span>
                )}
              </span>
              {id === "vercel" && <Ext href={GATEWAY_URL}>Vercel 用量</Ext>}
            </div>
          </>
        ) : (
          <Guide id={id} cloudflare={cloudflare} />
        )}
      </div>
    </details>
  );
}

/** 功能分配的一行：选项写成「服务商 - 模型」。不支持这项功能的服务商不列出；未配置的列出但不可选。 */
function AssignRow({ feature, status, value, onChange }: { feature: Feature; status: AiStatus; value: AiProvider | null; onChange?: (id: AiProvider) => void }) {
  const options = PROVIDERS.filter((id) => MODELS[id][feature]).map((id) => ({
    id,
    label: `${NAMES[id]} - ${MODELS[id][feature]}`,
    ready: configured(status, id),
  }));
  const usable = options.filter((o) => o.ready);
  const props = {
    id: `ai-assign-${feature}`,
    className: `${selectClass} w-full`,
    value: value ?? "",
    onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange?.(e.target.value as AiProvider),
  };
  const children = (
    <>
      {!value && <option value="">没有可用的服务商</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id} disabled={!o.ready}>
          {o.label}
          {o.ready ? "" : "（未配置）"}
        </option>
      ))}
    </>
  );
  // 没得选时锁住，并说明原因。
  const tip =
    usable.length === 0
      ? "没有已配置的服务商"
      : options.length === 1
        ? `暂时只支持 ${options[0]!.label}`
        : `${options.filter((o) => !o.ready).map((o) => NAMES[o.id]).join("、")} 未配置`;
  return (
    <div className="contents">
      <Label htmlFor={props.id} className="text-muted-foreground">
        {FEATURES[feature]}
      </Label>
      {usable.length > 1 && onChange ? <select {...props}>{children}</select> : <LockedSelect tip={tip} label={FEATURES[feature]} {...props}>{children}</LockedSelect>}
    </div>
  );
}

/** 设置页的 AI 功能（ADR 0007）：开关、服务商与功能分配。默认关闭；开启前提示原稿片段会发送到哪些服务。 */
export function AiSettingsCard() {
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: aiStatusQueryKey, queryFn: fetchAiStatus });
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth, staleTime: Infinity });
  const [draftEnabled, setDraftEnabled] = useState<boolean | null>(null);
  const [draftLines, setDraftLines] = useState<AiProvider | null>(null);
  const [done, setDone] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const save = useMutation({
    mutationFn: saveAiSettings,
    onSuccess: (next) => {
      queryClient.setQueryData(aiStatusQueryKey, next);
      setDraftEnabled(null);
      setDraftLines(null);
      setDone(true);
    },
  });

  const s = status.data;
  const savedEnabled = !!s?.enabled;
  const enabled = draftEnabled ?? savedEnabled;
  const savedLines = s?.lines?.service ?? null;
  const lines = draftLines ?? savedLines;
  const dirty = s !== undefined && (enabled !== savedEnabled || lines !== savedLines);
  // 只在所有者改过分配时写入：没改时留空，部署以后加了 Vercel 仍按默认改用它。
  const body = { enabled, ...(draftLines ? { lines: draftLines } : {}) };
  // 开启前确认：说明原稿片段会发给哪些服务。
  const targets = [s?.mode && "Cloudflare", lines === "vercel" && "Vercel"].filter(Boolean).join("、");

  const onSave = () => {
    if (enabled && !savedEnabled) {
      save.reset();
      setConfirmEnable(true);
      return;
    }
    save.mutate(body);
  };
  function closeEnable() {
    if (save.isPending) return;
    save.reset();
    setConfirmEnable(false);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>AI 功能</CardTitle>
        <CardDescription>整理时可以手动让 AI 识别书名、作者、简介，并复核章节划分。按调用计费，有免费额度。AI 出错时只用规则整理。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {status.isError && <p className="text-sm text-destructive">{describeError(status.error)}</p>}
        <div className="flex items-center gap-3">
          <Checkbox
            id="ai-enabled"
            checked={enabled}
            disabled={!s?.configured || save.isPending}
            onCheckedChange={(checked) => {
              setDraftEnabled(checked === true);
              setDone(false);
            }}
          />
          <Label htmlFor="ai-enabled">开启 AI 功能</Label>
        </div>
        {s && health.data && (
          <>
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">服务商</h3>
              {PROVIDERS.map((id) => (
                <ProviderCard key={id} id={id} status={s} cloudflare={health.data.runtime === "cloudflare"} />
              ))}
            </section>
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">功能分配</h3>
              <div className="grid grid-cols-[auto_minmax(0,20rem)] items-center gap-x-3 gap-y-2 text-sm">
                <AssignRow feature="metadata" status={s} value={s.metadata ? "workers-ai" : null} />
                <AssignRow
                  feature="lines"
                  status={s}
                  value={lines}
                  onChange={(id) => {
                    setDraftLines(id);
                    setDone(false);
                  }}
                />
              </div>
            </section>
          </>
        )}
        <div className="flex items-center gap-3">
          <Button disabled={!s?.configured || save.isPending || !dirty} onClick={onSave}>
            {save.isPending ? "保存中…" : "保存"}
          </Button>
          {done && <span className="text-sm text-muted-foreground">已保存</span>}
          {!confirmEnable && save.isError && <span className="text-sm text-destructive">{describeError(save.error)}</span>}
        </div>
      </CardContent>
      <ConfirmDialog
        open={confirmEnable}
        onOpenChange={(open) => !open && closeEnable()}
        title="开启 AI 功能？"
        description={`开启后，在整理页点击 AI 按钮时，原稿片段会发送到${targets}处理。`}
        confirmLabel={save.isPending ? "开启中…" : "开启"}
        pending={save.isPending}
        error={save.isError ? describeError(save.error) : null}
        onConfirm={() => save.mutate(body, { onSuccess: () => setConfirmEnable(false) })}
      />
    </Card>
  );
}
