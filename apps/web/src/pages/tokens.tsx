import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EllipsisVerticalIcon } from "lucide-react";
import { describeError, formatDateTime } from "@/api/books";
import {
  bookSourceQueryKey,
  createToken,
  deleteToken,
  fetchBookSource,
  fetchTokens,
  legadoImportLink,
  revokeToken,
  tokensQueryKey,
  updateTokenScopes,
  type AccessToken,
  type TokenScope,
} from "@/api/tokens";
import { DEFAULT_SCOPES, ScopeFields, ScopeSummary } from "@/components/token-scopes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";

const formatTime = (iso: string | null) => (iso ? formatDateTime(iso) : "从未");

export function TokensPage() {
  const queryClient = useQueryClient();
  const tokens = useQuery({ queryKey: tokensQueryKey, queryFn: fetchTokens });
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<TokenScope[]>(DEFAULT_SCOPES);
  // 正在修改权限的访问令牌。
  const [editing, setEditing] = useState<{ id: string; scopes: TokenScope[] } | null>(null);
  // 当前展开书源的访问令牌。
  const [openId, setOpenId] = useState<string | null>(null);
  // 等待确认的撤销或删除操作。
  const [pending, setPending] = useState<{ kind: "revoke" | "delete"; token: AccessToken } | null>(null);

  const create = useMutation({
    mutationFn: createToken,
    onSuccess: ({ token, bookSource, importUrl }) => {
      queryClient.setQueryData(bookSourceQueryKey(token.id), { bookSource, importUrl });
      setOpenId(token.id);
      setEditing(null);
      setName("");
      setScopes(DEFAULT_SCOPES);
      void queryClient.invalidateQueries({ queryKey: tokensQueryKey });
    },
  });

  const updateScopes = useMutation({
    mutationFn: updateTokenScopes,
    onSuccess: async (_, { id }) => {
      await queryClient.invalidateQueries({ queryKey: tokensQueryKey });
      setEditing((current) => (current?.id === id ? null : current));
    },
  });

  const revoke = useMutation({
    mutationFn: revokeToken,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokensQueryKey }),
  });

  const remove = useMutation({
    mutationFn: deleteToken,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokensQueryKey }),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    create.mutate({ name, scopes });
  }

  function confirmPending() {
    if (!pending) return;
    const { kind, token } = pending;
    if (openId === token.id) setOpenId(null);
    if (editing?.id === token.id) setEditing(null);
    const mutation = kind === "revoke" ? revoke : remove;
    mutation.mutate(token.id, { onSuccess: () => setPending(null) });
  }

  const confirming = revoke.isPending || remove.isPending;
  function closePending() {
    if (confirming) return;
    revoke.reset();
    remove.reset();
    setPending(null);
  }
  const dialog = pending
    ? pending.kind === "revoke"
      ? {
          title: `撤销「${pending.token.name}」？`,
          description: "撤销后，使用这个访问令牌的阅读客户端会立即无法读取书库。",
          mutation: revoke,
          variant: "default" as const,
          label: revoke.isPending ? "撤销中…" : "撤销",
        }
      : {
          title: `删除「${pending.token.name}」？`,
          description: `删除后，${pending.token.revokedAt ? "" : "使用这个访问令牌的阅读客户端会立即无法读取书库，"}这条记录不能恢复。`,
          mutation: remove,
          variant: "destructive" as const,
          label: remove.isPending ? "删除中…" : "删除",
        }
    : null;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">访问令牌</h1>
      <Card>
        <CardHeader>
          <CardTitle>新建访问令牌</CardTitle>
          <CardDescription>
            建议每个阅读客户端使用独立的访问令牌。创建后选择「阅读」或「轻悦时光」导入书源。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="token-name">名称</Label>
              <Input
                id="token-name"
                value={name}
                maxLength={50}
                placeholder="例如：我的手机"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <ScopeFields value={scopes} onChange={setScopes} disabled={create.isPending} />
            <Button type="submit" className="w-fit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? "创建中…" : "创建"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {tokens.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{describeError(tokens.error)}</span>
          <Button size="xs" variant="outline" disabled={tokens.isFetching} onClick={() => void tokens.refetch()}>
            重试
          </Button>
        </div>
      )}
      {create.isError && <p className="text-sm text-destructive">{describeError(create.error)}</p>}
      {tokens.data?.length === 0 && <p className="text-sm text-muted-foreground">还没有访问令牌。</p>}
      <ul className="flex flex-col gap-3">
        {tokens.data?.map((token) => {
          const active = !token.revokedAt;
          const open = openId === token.id;
          return (
            <li key={token.id}>
              <Card>
                <CardContent className="flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2 font-medium">
                        {token.name}
                        {!active && <Badge variant="destructive">已撤销</Badge>}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        创建于 {formatTime(token.createdAt)} · 最近使用 {formatTime(token.lastUsedAt)}
                        {token.revokedAt && ` · 撤销于 ${formatTime(token.revokedAt)}`}
                      </div>
                      {active && <ScopeSummary value={token.scopes} />}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {active && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-expanded={editing?.id === token.id}
                          disabled={updateScopes.isPending}
                          onClick={() => {
                            updateScopes.reset();
                            setOpenId(null);
                            setEditing(editing?.id === token.id ? null : { id: token.id, scopes: token.scopes });
                          }}
                        >
                          权限
                        </Button>
                      )}
                      {active && token.viewable && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setEditing(null);
                            setOpenId(open ? null : token.id);
                          }}
                        >
                          {open ? "收起书源" : "查看书源"}
                        </Button>
                      )}
                      {active && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={revoke.isPending}
                          onClick={() => {
                            revoke.reset();
                            setPending({ kind: "revoke", token });
                          }}
                        >
                          撤销
                        </Button>
                      )}
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={remove.isPending}
                        onClick={() => {
                          remove.reset();
                          setPending({ kind: "delete", token });
                        }}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                  {active && !token.viewable && (
                    <p className="text-xs text-muted-foreground">这个访问令牌创建时没有保存明文，无法再次查看书源。</p>
                  )}
                  {active && editing?.id === token.id && (
                    <div className="flex flex-col gap-4 border-t pt-4">
                      <ScopeFields
                        value={editing.scopes}
                        onChange={(next) => setEditing({ id: token.id, scopes: next })}
                        disabled={updateScopes.isPending}
                      />
                      {updateScopes.isError && (
                        <p role="alert" className="text-sm text-destructive">{describeError(updateScopes.error)}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" disabled={updateScopes.isPending} onClick={() => updateScopes.mutate(editing)}>
                          {updateScopes.isPending ? "保存中…" : "保存权限"}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={updateScopes.isPending} onClick={() => setEditing(null)}>
                          取消
                        </Button>
                        <span className="text-xs text-muted-foreground">保存后立即生效。阅读（Legado）里的编辑按钮，重新导入书源后才有。</span>
                      </div>
                    </div>
                  )}
                  {open && <BookSourcePanel tokenId={token.id} />}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={dialog !== null}
        onOpenChange={(open) => !open && closePending()}
        title={dialog?.title ?? ""}
        description={dialog?.description ?? ""}
        confirmLabel={dialog?.label ?? ""}
        confirmVariant={dialog?.variant}
        pending={confirming}
        error={dialog?.mutation.isError ? describeError(dialog.mutation.error) : null}
        onConfirm={confirmPending}
      />
    </div>
  );
}

function BookSourcePanel({ tokenId }: { tokenId: string }) {
  const source = useQuery({ queryKey: bookSourceQueryKey(tokenId), queryFn: () => fetchBookSource(tokenId) });
  const [copied, setCopied] = useState<"url" | "json" | "error" | null>(null);
  const [client, setClient] = useState<"legado" | "qysg">("legado");
  const address = useRef<HTMLInputElement>(null);
  const copySequence = useRef(0);

  if (source.isPending) return <p className="text-sm text-muted-foreground">读取书源…</p>;
  if (source.isError) return <p className="text-sm text-destructive">{describeError(source.error)}</p>;

  const qysg = client === "qysg";
  const importUrl = qysg ? `${source.data.importUrl}/qysg.json` : source.data.importUrl;
  const json = JSON.stringify(source.data.bookSource, null, 2);
  async function copy(kind: "url" | "json", text: string) {
    const sequence = ++copySequence.current;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      } else if (kind === "url" && address.current) {
        // 局域网 HTTP 没有异步剪贴板，选中地址后用浏览器复制命令。
        address.current.select();
        if (!document.execCommand?.("copy")) return setCopied("error");
      } else {
        return setCopied("error");
      }
      if (sequence === copySequence.current) setCopied(kind);
    } catch {
      if (sequence === copySequence.current) setCopied("error");
    }
  }

  return (
    <div className="flex flex-col gap-4 border-t pt-4">
      <div className="w-fit">
        <Segmented
          label="阅读客户端"
          options={[{ value: "legado", label: "阅读（Legado）" }, { value: "qysg", label: "轻悦时光" }]}
          value={client}
          onChange={(value) => {
            copySequence.current++;
            setClient(value);
            setCopied(null);
          }}
        />
      </div>
      <p className="text-xs text-muted-foreground">书源和导入地址都含访问令牌，不要分享。</p>
      {copied === "error" && <p role="alert" className="text-sm text-destructive">复制失败，请手动复制。</p>}
      <section className="flex flex-col gap-2">
        <h3 className="text-base font-medium">网络导入</h3>
        <p className="text-xs text-muted-foreground">
          {qysg ? (
            <>在轻悦时光的「我的 → 书源管理 → <EllipsisVerticalIcon className="inline size-3" aria-label="更多菜单" role="img" /> → 网络导入」中粘贴地址，选中书源后点「导入」。</>
          ) : (
            "在「阅读」中选择「书源管理 → 网络导入」，粘贴这个地址。手机上也可以直接点「在阅读中打开」。"
          )}
        </p>
        <Input ref={address} readOnly value={importUrl} onFocus={(e) => e.target.select()} />
        <div className="flex gap-2">
          <Button size="sm" onClick={() => copy("url", importUrl)}>
            {copied === "url" ? "已复制" : "复制导入地址"}
          </Button>
          {!qysg && (
            <Button size="sm" variant="outline" asChild>
              <a href={legadoImportLink(importUrl)}>在阅读中打开</a>
            </Button>
          )}
        </div>
      </section>
      {!qysg && (
        <details>
          <summary className="cursor-pointer text-base font-medium select-none">书源 JSON</summary>
          <div className="mt-2 flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">在「阅读」中选择「书源管理 → 剪贴板导入」。</p>
            <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs">{json}</pre>
            <div>
              <Button size="sm" variant="outline" onClick={() => copy("json", json)}>
                {copied === "json" ? "已复制" : "复制书源 JSON"}
              </Button>
            </div>
          </div>
        </details>
      )}
    </div>
  );
}
