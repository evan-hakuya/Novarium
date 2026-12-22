#!/usr/bin/env bash
# 用法：scripts/finish-pr.sh <issue> <pr>
# 收尾一个评审已处理的 PR：等必需检查通过后合并（docs/agents/workflow.md 第 6、9–11 步）：
# 只在全部验收项都满足时用：它把 issue 的每个 - [ ] 都勾上。
# 勾选 issue 验收项、squash 合并、切回 main、部署、查 health 与 verified；设了 NOVARIUM_SAMPLES 时再跑样本评估。
set -euo pipefail
issue=${1:?issue number}
pr=${2:?pr number}
cd "$(git rev-parse --show-toplevel)"
# gh 和 git push 偶尔 TLS 超时，重试几次。
retry() { for _ in 1 2 3 4 5; do "$@" && return 0; sleep 3; done; return 1; }

# 刚推送时 GitHub 还没建出检查，`gh pr checks` 会给出上一个提交的结果；所以按提交查，轮询到必需检查都出现并通过（通常 2 分钟左右）。
# 改 PR 标题会让同一提交再跑一次 title，同名检查只看最新一次。
REQUIRED="check e2e title"
wait_ci() {
  for _ in $(seq 1 60); do # 每 15 秒一次，最多 15 分钟
    states=$(gh api "repos/{owner}/{repo}/commits/$head/check-runs?per_page=100" \
      -q '.check_runs | group_by(.name)[] | max_by(.id) | "\(.name)=\(.conclusion // .status)"' 2>/dev/null | grep -E "^(${REQUIRED// /|})=" || true)
    if grep -qE "=(failure|cancelled|timed_out|action_required|startup_failure)$" <<<"$states"; then echo "CI failed:"; echo "$states"; return 1; fi
    ok=1
    for name in $REQUIRED; do grep -qx "$name=success" <<<"$states" || ok=0; done
    [ "$ok" = 1 ] && return 0
    sleep 15
  done
  echo "CI did not finish in 15 minutes:"
  echo "$states"
  return 1
}
branch=$(gh pr view "$pr" --json headRefName -q .headRefName) # PR 号写错或 gh 未登录时立刻失败，不白等
# 合并请求成功、回包却超时时，再次合并会报「已合并」：以 PR 状态为准。
merged() { [ "$(gh pr view "$pr" --json state -q .state)" = MERGED ]; }
merge() { gh pr merge "$pr" --squash --delete-branch --match-head-commit "$head" || merged; }
if ! merged; then # 合并后的步骤失败时可以重跑：远端分支已删，直接接着做
  # 直接问 git：PR 接口里的最新提交可能滞后
  head=$(retry git ls-remote --exit-code origin "refs/heads/$branch" | cut -f1) || { echo "remote branch not found: $branch"; exit 1; }
  echo "waiting for CI on ${head:0:7}"
  wait_ci
  retry merge
fi
# 合并后才勾选，合并失败时 issue 不会被误勾。
body=$(gh issue view "$issue" --json body -q .body)
retry gh issue edit "$issue" --body "${body//- \[ \]/- [x]}" >/dev/null
git switch -q main && retry git pull -q && retry git fetch -q --prune
git branch -D "$branch" 2>/dev/null || true
# 部署失败要让脚本失败：否则 health 打到旧版本照样 200。
log=$(mktemp)
if ! pnpm deploy:cf >"$log" 2>&1; then tail -20 "$log"; exit 1; fi
grep -E "Current Version ID" "$log" || true
echo "health $(curl -s -o /dev/null -w '%{http_code}' https://novarium.lzgshsj.workers.dev/api/health)"
git log --oneline -1
echo "verified $(gh api 'repos/evan-hakuya/Novarium/commits?per_page=1' -q '.[0].commit.verification.verified') issue $(gh issue view "$issue" --json state -q .state)"
if [ -n "${NOVARIUM_SAMPLES:-}" ]; then pnpm --filter @novarium/core eval 2>&1 | grep "与基线不同" || true; fi
