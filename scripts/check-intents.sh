#!/usr/bin/env bash
# src/shared/undefined-meanings.ts の名前を brand(unique symbol)に差し替えても、
# ライブラリが型検査を通り、名前で意思を書いた利用者のコードが動くことを確かめる。
# 作業ツリーは書き換えず、src を一時ディレクトリに写してから差し替える
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$root/.tmp/check-intents"
meanings="$work/src/shared/undefined-meanings.ts"
intents_test="src/rule-set/intents.test.ts"

rm -rf "$work"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
cp -r "$root/src" "$work/src"

# 差し替えが1つも起きなければ、何も確かめていないことになる
if ! grep -qE '^export const [A-Z_]+ = undefined;$' "$meanings"; then
  echo "check-intents: no names to brand in undefined-meanings.ts" >&2
  exit 1
fi
sed -i -E 's/^export const ([A-Z_]+) = undefined;$/export const \1: unique symbol = Symbol("\1");/' "$meanings"

# 利用者のコードにあたるテストは undefined や省略で書いているので型検査から外し、名前で書いたテストだけを含める
cat > "$work/tsconfig.json" <<JSON
{
  "extends": "../../tsconfig.json",
  "include": ["src"],
  "exclude": ["src/**/*.test.ts", "src/**/*.test-d.ts"],
  "files": ["$intents_test"]
}
JSON

cd "$root"
pnpm exec tsc -p "$work/tsconfig.json"
pnpm exec vp test run --root "$work" "$intents_test"
