import type * as Result from "../shared/result.ts";
import type { Evaluate, Facts } from "../pipeline/when/shape.ts";
import type { CREATE_NEW, NO_UPDATE, USE_DEFAULT } from "../shared/undefined-meanings.ts";

// 呼び出しの入力の型から分かること。意思の名前だけを書いた項目は指定していない。
// 意思と値のどちらもありうる型の項目や、型に現れない項目は、指定したか分からないものとして扱う
type GivenFact<V, Skip, IfValue> = [V] extends [Skip] ? "no" : [Skip] extends [V] ? "maybe" : IfValue;
// update は値を書いた項目を必ず input に入れる。create は検証の出力から input を作るので、値を書いても言い切らない
export type UpdateFacts<In> = {
  readonly op: "update";
  readonly given: { readonly [K in keyof In]-?: GivenFact<In[K], NO_UPDATE, "yes"> };
};
export type CreateFacts<In> = {
  readonly op: "create";
  readonly given: { readonly [K in keyof In]-?: GivenFact<In[K], USE_DEFAULT, "maybe"> };
};
type IdOf<In> = "id" extends keyof In ? In["id" & keyof In] : CREATE_NEW;
export type UpsertFacts<In> = [IdOf<In>] extends [CREATE_NEW]
  ? CreateFacts<Omit<In, "id">>
  : [CREATE_NEW] extends [IdOf<In>]
    ? CreateFacts<Omit<In, "id">> | UpdateFacts<In>
    : UpdateFacts<In>;

// 並べた順に rule を見て、前の rule が書きうる項目を積み上げながら、当たりうる rule の失敗だけを集める
type Reachable<Es, Fa extends Facts, Written = never, Acc = never> = Es extends readonly [infer En, ...infer Rest]
  ? En extends { readonly shape: infer Sh; readonly error: infer Er; readonly writes: infer Wr }
    ? Reachable<Rest, Fa, Written | Wr, [Evaluate<Sh, Fa, Written>] extends ["no"] ? Acc : Acc | Er>
    : never
  : Acc;

// rule の記録が並びとして分からない線路(型を書き下した線路など)では、すべての失敗を残す
export type ReachableFailure<Es, E, Fa> = Es extends readonly unknown[]
  ? number extends Es["length"]
    ? E
    : Fa extends Facts
      ? Reachable<Es, Fa>
      : never
  : E;

// メソッドの失敗の型を、呼び出し方から当たりうる rule の失敗に絞る。
// 型だけでは確かめられないので、ここで型アサーションを使う。成り立つ理由:
// - 線路は失敗した rule を evaluate で判定し、呼び出し方から当たらない(no)なら Panic にする(Ruleset の assertReachable)。
//   なので返ってくる失敗の rule は、実際の呼び出しで no と判定されていない
// - Evaluate は evaluate と同じ規則で、Facts は実際の呼び出しを入力の型の分だけ粗くしたもの、
//   前の rule が書きうる項目は実際に変えた項目を含む。粗くしても no と判定された rule は、実際の呼び出しでも no になる
// - よって、型で no と判定した rule の失敗は返らず、返る失敗は Narrow に入る
type SuccessValue<R> = R extends Result.Success<infer T> ? T : never;
export const reachable = <R extends Result.Result<unknown, unknown>, Narrow>(
  r: R,
): Result.Result<SuccessValue<R>, Narrow> => r as Result.Result<SuccessValue<R>, Narrow>;
