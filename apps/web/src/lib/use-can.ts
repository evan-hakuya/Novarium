import { useQuery } from "@tanstack/react-query";
import { fetchSession, sessionQueryKey } from "@/api/auth";
import type { TokenScope } from "@/api/tokens";

/**
 * 当前会话能不能做某件事：受限会话只有访问令牌的权限（ADR 0016），"owner" 是只有所有者能做的事。
 * 只用来隐藏做不了的操作，真正的检查在服务端。会话由路由守卫先取好。
 */
export function useCan() {
  const { data } = useQuery({ queryKey: sessionQueryKey, queryFn: fetchSession, staleTime: 30_000 });
  return (scope: TokenScope | "owner") => !!data?.authenticated && (!data.scopes || (scope !== "owner" && data.scopes.includes(scope)));
}
