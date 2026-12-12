#!/usr/bin/env bash
# 推送《错位视野》到 K068/starship-repair
# 用法：在 Git Bash 里执行  bash src/scripts/push.sh
set -e
cd "$(dirname "$0")"

echo "==> 当前提交："
git log --oneline -2
echo ""

echo "==> 目标：https://github.com/K068/starship-repair (main)"
echo "==> 远端已有历史已保留，本次为快进推送（无需 --force）"
echo ""

# 沙箱/代理偶发 schannel 抖动，重试几次
for i in 1 2 3; do
  echo "==> 推送尝试 $i ..."
  if git push -u origin main; then
    echo ""
    echo "✅ 推送成功：https://github.com/K068/starship-repair"
    exit 0
  fi
  echo "   失败，3 秒后重试..."
  sleep 3
done

echo ""
echo "❌ 推送失败。首次推送需要认证，二选一："
echo ""
echo "【方式 A：Personal Access Token】"
echo "  1. 打开 https://github.com/settings/tokens/new"
echo "     勾选 repo 权限，生成后复制 token"
echo "  2. 在本目录执行："
echo "     git push -u origin main"
echo "     Username: K068"
echo "     Password: 粘贴刚才的 token（不是登录密码）"
echo ""
echo "【方式 B：GitHub CLI】"
echo "  winget install GitHub.cli"
echo "  gh auth login"
echo "  git push -u origin main"
exit 1
