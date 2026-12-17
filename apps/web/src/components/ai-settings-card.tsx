import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { aiFailureReason, aiStatusQueryKey, checkAi, fetchAiStatus, saveAiEnabled } from "@/api/ai";
import { describeError } from "@/api/books";
import { fetchHealth } from "@/api/health";
import { workerSettingsUrl } from "@/api/usage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";

const modeText = { binding: "Workers AI 绑定", rest: "Workers AI REST 接口" } as const;

/** Vercel 官方的控制台跳转链接（docs/agents/workers-ai.md）。 */
const GATEWAY_KEYS_URL = "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys";
const GATEWAY_URL = "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway&title=Go+to+AI+Gateway";

const linkClass = "inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2";

/** 章节复核还没用 Vercel 时的两步引导（#340）。Cloudflare 控制台不能用链接预填变量，所以写明要填什么。 */
function GatewayGuide({ cloudflare }: { cloudflare: boolean }) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed p-3 text-sm text-muted-foreground">
      <p>
        章节复核可以改用 Vercel AI Gateway 的 Liquid d1.3 Ultra：样本实测比 Workers AI 更准，自动采用的结论更少出错；复核一次约 $0.005，每月有 $5
        免费额度，每分钟最多 5 次请求。元数据识别仍用 Workers AI。原稿片段会发送到 Vercel，Vercel 不承诺不用于训练。
      </p>
      <ol className="flex list-decimal flex-col gap-2 pl-5">
        <li>
          <a href={GATEWAY_KEYS_URL} target="_blank" rel="noreferrer" className={linkClass}>
            创建 API key
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
          ：登录 Vercel 后点「Create key」，复制 key。账户要先绑定信用卡才能用免费额度；只绑卡不扣费，不购买额度就一直是免费档。
        </li>
        {cloudflare ? (
          <li>
            <a href={workerSettingsUrl(location.hostname)} target="_blank" rel="noreferrer" className={linkClass}>
              打开 Worker 设置
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
            ：在「变量和机密」中添加一个「密钥」类型的变量 <code>AI_GATEWAY_API_KEY</code>，值是上一步复制的 key。保存后刷新本页。
          </li>
        ) : (
          <li>
            在 <code>.env</code> 中加入下面一行，再运行 <code>docker compose up -d</code>。
            <pre className="mt-1 overflow-x-auto rounded bg-muted px-2 py-1 text-xs text-foreground">AI_GATEWAY_API_KEY=</pre>
          </li>
        )}
      </ol>
    </div>
  );
}

/** 设置页的 AI 复核开关（ADR 0007）。默认关闭；开启前提示原稿片段会发送到哪些服务。 */
export function AiSettingsCard() {
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: aiStatusQueryKey, queryFn: fetchAiStatus });
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth, staleTime: Infinity });
  const vercel = status.data?.lines?.service === "vercel";
  const [draftEnabled, setDraftEnabled] = useState<boolean | null>(null);
  const [done, setDone] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const toggle = useMutation({
    mutationFn: saveAiEnabled,
    onSuccess: (next) => {
      queryClient.setQueryData(aiStatusQueryKey, next);
      setDraftEnabled(null);
      setDone(true);
    },
  });
  const check = useMutation({ mutationFn: checkAi });

  const savedEnabled = !!status.data?.enabled;
  const enabled = draftEnabled ?? savedEnabled;
  const dirty = status.data !== undefined && enabled !== savedEnabled;

  const onSave = () => {
    if (enabled && !savedEnabled) {
      toggle.reset();
      setConfirmEnable(true);
      return;
    }
    toggle.mutate(enabled);
  };
  function closeEnable() {
    if (toggle.isPending) return;
    toggle.reset();
    setConfirmEnable(false);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>AI 复核</CardTitle>
        <CardDescription>
          整理时可以手动让 AI 识别书名、作者、简介，并复核章节划分。按调用计费，有免费额度。AI 出错时只用规则整理。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {status.isError && <p className="text-sm text-destructive">{describeError(status.error)}</p>}
        {status.data && !status.data.configured && (
          <p className="text-sm text-muted-foreground">
            未配置。Cloudflare 部署需要 <code>ai</code> 绑定；Docker 部署需要设置环境变量 <code>WORKERS_AI_ACCOUNT_ID</code> 与{" "}
            <code>WORKERS_AI_TOKEN</code>。章节复核也可以只用 Vercel AI Gateway，见下方。
          </p>
        )}
        <div className="flex items-center gap-2">
          <Checkbox
            id="ai-enabled"
            checked={enabled}
            disabled={!status.data?.configured || toggle.isPending}
            onCheckedChange={(checked) => {
              setDraftEnabled(checked === true);
              setDone(false);
            }}
          />
          <Label htmlFor="ai-enabled">开启 AI 复核</Label>
        </div>
        {status.data?.configured && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-muted-foreground">
              元数据识别：{status.data.mode ? modeText[status.data.mode] : "未配置 Workers AI"} · 章节复核：
              {status.data.lines?.service === "vercel" ? `Vercel AI Gateway（${status.data.lines.model}）` : "Workers AI（clef-2）"}
            </span>
            <Button variant="outline" size="sm" disabled={check.isPending} onClick={() => check.mutate()}>
              {check.isPending ? "测试中…" : "测试连接"}
            </Button>
            {check.isSuccess && <span className="text-muted-foreground">连接正常</span>}
            {check.isError && <span className="text-destructive">连接失败：{aiFailureReason(check.error)}</span>}
            {vercel && (
              <a href={GATEWAY_URL} target="_blank" rel="noreferrer" className={linkClass}>
                Vercel 用量
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
          </div>
        )}
        {status.data && !vercel && health.data && <GatewayGuide cloudflare={health.data.runtime === "cloudflare"} />}
        <div className="flex items-center gap-3">
          <Button disabled={!status.data?.configured || toggle.isPending || !dirty} onClick={onSave}>
            {toggle.isPending ? "保存中…" : "保存"}
          </Button>
          {done && <span className="text-sm text-muted-foreground">已保存</span>}
          {!confirmEnable && toggle.isError && <span className="text-sm text-destructive">{describeError(toggle.error)}</span>}
        </div>
      </CardContent>
      <ConfirmDialog
        open={confirmEnable}
        onOpenChange={(open) => !open && closeEnable()}
        title="开启 AI 复核？"
        description={`开启后，在整理页点击 AI 按钮时，原稿片段会发送到${[status.data?.mode && "Cloudflare", status.data?.lines?.service === "vercel" && "Vercel"].filter(Boolean).join("、")}处理。`}
        confirmLabel={toggle.isPending ? "开启中…" : "开启"}
        pending={toggle.isPending}
        error={toggle.isError ? describeError(toggle.error) : null}
        onConfirm={() => toggle.mutate(true, { onSuccess: () => setConfirmEnable(false) })}
      />
    </Card>
  );
}
