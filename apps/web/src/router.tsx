import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  useNavigate,
  Link,
} from "@tanstack/react-router";
import { LogOutIcon, MoonIcon, SunIcon, SunMoonIcon } from "lucide-react";
import { pickFilters } from "@/lib/library";
import { isSitePath } from "@/lib/site-path";
import { useTheme, type Theme } from "@/lib/theme";
import { useCan } from "@/lib/use-can";
import logoDarkUrl from "@/assets/logo-dark.svg";
import logoSealUrl from "@/assets/logo-seal.svg";
import logoUrl from "@/assets/logo.svg";
import { fetchSession, logout, sessionQueryKey } from "./api/auth";
import { ErrorPage } from "./components/error-page";
import { Button } from "./components/ui/button";
import { BookPage } from "./pages/book";
import { BooksPage } from "./pages/books";
import { ImportPage } from "./pages/import";
import { LoginPage } from "./pages/login";
import { PeoplePage, type PeopleSearch } from "./pages/people";
import { ReprocessPage } from "./pages/reprocess";
import { SettingsPage } from "./pages/settings";
import { StatsPage } from "./pages/stats";
import { TokensPage } from "./pages/tokens";
import { TrashPage } from "./pages/trash";

interface RouterContext {
  queryClient: QueryClient;
}

/** 主题按钮依次切换：跟随系统 → 浅色 → 深色。 */
const themeButton: Record<Theme, { label: string; Icon: typeof SunIcon; next: Theme }> = {
  system: { label: "跟随系统", Icon: SunMoonIcon, next: "light" },
  light: { label: "浅色", Icon: SunIcon, next: "dark" },
  dark: { label: "深色", Icon: MoonIcon, next: "system" },
};

const getSession = (queryClient: QueryClient) =>
  queryClient.fetchQuery({ queryKey: sessionQueryKey, queryFn: fetchSession, staleTime: 30_000 });

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => (
    <div className="min-h-svh bg-background text-foreground">
      <Outlet />
    </div>
  ),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  // to：登录后回到原来要去的页面，只接受站内路径（#425）。不合法的要写成 undefined：不返回的话，原始值仍会留在 search 里。
  validateSearch: (search: Record<string, unknown>): { to?: string } => ({
    to: typeof search.to === "string" && isSitePath(search.to) ? search.to : undefined,
  }),
  beforeLoad: async ({ context }) => {
    // 受限会话仍可以用密码登录。
    const session = await getSession(context.queryClient);
    if (session.authenticated && !session.scopes) throw redirect({ to: "/" });
  },
  component: () => (
    <main className="p-6 pt-24">
      <LoginPage />
    </main>
  ),
});

// 所有者页面的布局：未登录时跳转到登录页。
const ownerRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "owner",
  beforeLoad: async ({ context, location }) => {
    const { authenticated, scopes } = await getSession(context.queryClient);
    // 受限会话只能打开书详情页，有编辑正文的权限时还能打开重新整理页。
    const page = /^\/books\/[^/]+(\/reprocess)?\/?$/.exec(location.pathname);
    const allowed = !scopes || (page && (!page[1] || scopes.includes("edit")));
    if (!authenticated || !allowed) throw redirect({ to: "/login", search: location.href === "/" ? {} : { to: location.href } });
  },
  component: OwnerLayout,
});

function OwnerLayout() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [theme, setTheme] = useTheme();
  const { label, Icon, next } = themeButton[theme];
  const owner = useCan()("owner");

  async function onLogout() {
    await logout();
    queryClient.clear();
    await navigate({ to: "/login" });
  }

  return (
    <>
      {/* 手机上品牌只显示印章、退出登录只显示图标，导航文字不折行。 */}
      <header className="flex items-center justify-between gap-3 border-b px-4 max-[359px]:gap-1 max-[359px]:px-2 py-2 sm:px-6 sm:py-4">
        <div className="flex min-w-0 items-center gap-4 max-[359px]:gap-2 sm:gap-6">
          <span className="shrink-0">
            <img src={logoSealUrl} alt="Novarium 归藏" className="size-7 sm:hidden" />
            <img src={logoUrl} alt="Novarium 归藏" className="h-7 w-auto max-sm:hidden dark:hidden" />
            <img src={logoDarkUrl} alt="Novarium 归藏" className="hidden h-7 w-auto sm:dark:block" />
          </span>
          {owner && <nav className="flex gap-3 text-sm max-[359px]:gap-2 whitespace-nowrap text-muted-foreground sm:gap-4 [&>a]:py-2 pointer-coarse:[&>a]:py-3">
            <Link to="/" activeOptions={{ exact: true }} activeProps={{ className: "text-foreground" }}>
              书库
            </Link>
            <Link to="/stats" activeProps={{ className: "text-foreground" }}>
              统计
            </Link>
            <Link to="/tokens" activeProps={{ className: "text-foreground" }}>
              访问令牌
            </Link>
            <Link to="/settings" activeProps={{ className: "text-foreground" }}>
              设置
            </Link>
          </nav>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="size-11 px-0 pointer-fine:sm:size-9"
            aria-label={`主题：${label}，点击切换为${themeButton[next].label}`}
            title={`主题：${label}`}
            onClick={() => setTheme(next)}
          >
            <Icon aria-hidden className="size-5" />
          </Button>
          {owner && <Button variant="ghost" size="sm" className="pointer-coarse:min-h-11 max-sm:size-11 max-sm:px-0" aria-label="退出登录" onClick={onLogout}>
            <LogOutIcon aria-hidden className="size-5 sm:hidden" />
            <span className="max-sm:hidden">退出登录</span>
          </Button>}
        </div>
      </header>
      <main className="mx-auto max-w-5xl p-6">
        <Outlet />
      </main>
    </>
  );
}

/** 地址里的章节序号；无效时不要。 */
const order = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);

const booksRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/",
  component: BooksPage,
  // 从统计页带来的筛选，如 ?tag=["恋爱"]。
  validateSearch: pickFilters,
});

const importRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/import",
  component: ImportPage,
});

const bookRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/books/$bookId",
  component: BookPage,
  // 从角色页来：打开 chapter 这一章，标出 mark 中最先出现的名字（ADR 0017）。
  validateSearch: (search: Record<string, unknown>): { chapter?: number; mark?: string[] } => ({
    chapter: order(search.chapter),
    mark: Array.isArray(search.mark) && search.mark.length > 0 && search.mark.every((w) => typeof w === "string" && w) ? search.mark : undefined,
  }),
});

const peopleRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/books/$bookId/people",
  component: PeoplePage,
  // 展开的行、选中的章节等放在地址里：看完章节返回时还在。name 用 JSON 解析，纯数字的名字会变成数字，要转回来。
  validateSearch: (search: Record<string, unknown>): PeopleSearch => ({
    name: search.name === undefined ? undefined : String(search.name),
    view: search.view === "relations" ? "relations" : undefined,
    pair: typeof search.pair === "string" ? search.pair : undefined,
    rest: search.rest === true || undefined,
    at: order(search.at),
    all: search.all === true || undefined,
    whole: search.whole === true || undefined,
  }),
});

const reprocessRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/books/$bookId/reprocess",
  component: ReprocessPage,
  // edit：从书详情页的「编辑」或阅读客户端进入，打开时就进入编辑模式。chapter：客户端里正在读的那一章，直接打开它的正文（#425）。
  // at：正在读的位置，格式见 lib/landing.ts（#436）。
  validateSearch: (search: Record<string, unknown>): { edit?: boolean; chapter?: number; at?: string } => ({
    edit: search.edit === true || search.edit === "1" || undefined,
    chapter: order(search.chapter),
    at: typeof search.at === "string" ? search.at : undefined,
  }),
});

const statsRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/stats",
  component: StatsPage,
});

const tokensRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/tokens",
  component: TokensPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/settings",
  component: SettingsPage,
});

const trashRoute = createRoute({
  getParentRoute: () => ownerRoute,
  path: "/trash",
  component: TrashPage,
});

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree: rootRoute.addChildren([
      loginRoute,
      ownerRoute.addChildren([booksRoute, importRoute, bookRoute, peopleRoute, reprocessRoute, statsRoute, tokensRoute, settingsRoute, trashRoute]),
    ]),
    context: { queryClient },
    defaultErrorComponent: ErrorPage,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
