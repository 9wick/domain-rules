// 利用者が undefined を渡す・項目を省くことで伝える意思の一覧。
// 本来は brand で区別したいが、利用者の入力に brand を求めると書きにくいので、値は undefined のまま名前で意思を示す

// 更新で、既存の値を変えない
export const NO_UPDATE = undefined;

// 作成で、値は既定に任せる
export const USE_DEFAULT = undefined;

// upsert で、新しく作る
export const CREATE_NEW = undefined;

// changed で、条件を付けない
export const NO_CONDITION = undefined;
export type NO_CONDITION = typeof NO_CONDITION;
