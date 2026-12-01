// 利用者が名前で伝える意思の一覧。値は brand なので、undefined を渡したり項目を省いたりしても、この意思にはならない。
// 入力の型に項目がすべて現れるので、呼び出しで指定した項目を型から読み取れる。メソッドが当たらない rule の失敗を型から外すのに使う。
// brand をやめて undefined に戻せるよう、ライブラリは次を守る。
// - 意思を undefined と直接比べず、ここの名前と比べる。項目がない状態を見るとき(検証の後の next など)だけ undefined と比べる
// - 意思を受け取る入力の型は Intended で書く
// 名前を undefined に戻してもライブラリが型検査を通って同じに動くことは、scripts/check-intents.sh(pnpm check:intents)で確かめる

// 更新で、既存の値を変えない
export const NO_UPDATE: unique symbol = Symbol("NO_UPDATE");
export type NO_UPDATE = typeof NO_UPDATE;

// 作成で、値は既定に任せる
export const USE_DEFAULT: unique symbol = Symbol("USE_DEFAULT");
export type USE_DEFAULT = typeof USE_DEFAULT;

// upsert で、新しく作る
export const CREATE_NEW: unique symbol = Symbol("CREATE_NEW");
export type CREATE_NEW = typeof CREATE_NEW;

// changed で、条件を付けない
export const NO_CONDITION: unique symbol = Symbol("NO_CONDITION");
export type NO_CONDITION = typeof NO_CONDITION;

// 各項目に、値の代わりに意思 N を書ける入力。N が undefined のあいだは項目を省いて意思を示せる。
// N を brand にすると項目を省けなくなり、undefined も値として受け付けないので、名前で書くしかなくなる
export type Intended<T, N> = undefined extends N
  ? { readonly [K in keyof T]?: Exclude<T[K], undefined> | N }
  : { readonly [K in keyof T]-?: Exclude<T[K], undefined> | N };
