#!/usr/bin/env bash
# src/shared/undefined-meanings.ts の名前を brand(unique symbol)から undefined に戻しても、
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
if ! grep -qE '^export const [A-Z_]+: unique symbol = Symbol\("[A-Z_]+"\);$' "$meanings"; then
  echo "check-intents: no brands to replace in undefined-meanings.ts" >&2
  exit 1
fi
sed -i -E 's/^export const ([A-Z_]+): unique symbol = Symbol\("[A-Z_]+"\);$/export const \1 = undefined;/' "$meanings"

# 利用者のコードにあたるテストは brand を前提に書いているので型検査から外し、名前だけで書いたテストを含める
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
