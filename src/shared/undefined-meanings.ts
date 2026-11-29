// 利用者が undefined を渡す・項目を省くことで伝える意思の一覧。
// 本来は brand で区別したいが、利用者の入力に brand を求めると書きにくいので、値は undefined のまま名前で意思を示す

// 更新で、既存の値を変えない
export const NO_UPDATE = undefined;
export type NO_UPDATE = typeof NO_UPDATE;

// 作成で、値は既定に任せる
export const USE_DEFAULT = undefined;
export type USE_DEFAULT = typeof USE_DEFAULT;

// upsert で、新しく作る
export const CREATE_NEW = undefined;
export type CREATE_NEW = typeof CREATE_NEW;

// changed で、条件を付けない
export const NO_CONDITION = undefined;
export type NO_CONDITION = typeof NO_CONDITION;

// 各項目に、値の代わりに意思 N を書ける入力。N が undefined のあいだは項目を省いて意思を示せる。
// N を brand にすると項目を省けなくなり、undefined も値として受け付けないので、名前で書くしかなくなる
export type Intended<T, N> = undefined extends N
  ? { readonly [K in keyof T]?: Exclude<T[K], undefined> | N }
  : { readonly [K in keyof T]-?: Exclude<T[K], undefined> | N };
