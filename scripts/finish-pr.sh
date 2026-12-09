#!/usr/bin/env bash
# 用法：scripts/finish-pr.sh <issue> <pr>
# 收尾一个 CI 已通过、评审已处理的 PR（docs/agents/workflow.md 第 6、9–11 步）：
# 只在全部验收项都满足时用：它把 issue 的每个 - [ ] 都勾上。
# 勾选 issue 验收项、squash 合并、切回 main、部署、查 health 与 verified；设了 NOVARIUM_SAMPLES 时再跑样本评估。
set -euo pipefail
issue=${1:?issue number}
pr=${2:?pr number}
cd "$(git rev-parse --show-toplevel)"
# gh 和 git push 偶尔 TLS 超时，重试几次。
retry() { for _ in 1 2 3 4 5; do "$@" && return 0; sleep 3; done; return 1; }

body=$(gh issue view "$issue" --json body -q .body)
retry gh issue edit "$issue" --body "${body//- \[ \]/- [x]}" >/dev/null
branch=$(gh pr view "$pr" --json headRefName -q .headRefName)
retry gh pr merge "$pr" --squash --delete-branch
git switch -q main && retry git pull -q && retry git fetch -q --prune
git branch -D "$branch" 2>/dev/null || true
pnpm deploy:cf 2>&1 | grep -E "Current Version ID|ERROR" || true
echo "health $(curl -s -o /dev/null -w '%{http_code}' https://novarium.lzgshsj.workers.dev/api/health)"
git log --oneline -1
echo "verified $(gh api 'repos/evan-hakuya/Novarium/commits?per_page=1' -q '.[0].commit.verification.verified') issue $(gh issue view "$issue" --json state -q .state)"
if [ -n "${NOVARIUM_SAMPLES:-}" ]; then pnpm --filter @novarium/core eval 2>&1 | grep "与基线不同" || true; fi
