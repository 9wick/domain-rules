import type { WhenDescription } from "./when.ts";

// when が当たりうるかを、呼び出し方だけから判定した答え。値を見ないと決まらないものは maybe にする
export type Possibility = "yes" | "no" | "maybe";

// when の形を型で持つもの。実行時の説明 WhenDescription と同じ builder が同時に作り、判定の規則も同じものを型と実行時の両方に書く。
// changed の create は、作成でも当たりうるか。pre を条件にした changed は、作成では当たらない
export type Shape =
  | { readonly k: "always" }
  | { readonly k: "onCreate" }
  | { readonly k: "given"; readonly f: string }
  | { readonly k: "changed"; readonly f: string; readonly create: boolean }
  | { readonly k: "opaque" }
  | { readonly k: "and" | "or"; readonly c: readonly Shape[] }
  | { readonly k: "not"; readonly c: Shape };
export type Opaque = { readonly k: "opaque" };

// 呼び出し方から分かること。given は項目ごとに、呼び出しで値を指定したか
export type Facts = { readonly op: "create" | "update"; readonly given: { readonly [f: string]: Possibility } };

type Not<P> = [P] extends ["yes"] ? "no" : [P] extends ["no"] ? "yes" : "maybe";
// 項目が union の changed のように、1つの条件の答えが union になることがある。言い切れるのは答えが1つに決まるときだけ
type Exactly<P, X extends Possibility> = [P] extends [X] ? true : false;
type AnyIs<Ps, X extends Possibility> = Ps extends readonly [infer P, ...infer Rest]
  ? Exactly<P, X> extends true
    ? true
    : AnyIs<Rest, X>
  : false;
type AllAre<Ps, X extends Possibility> = Ps extends readonly [infer P, ...infer Rest]
  ? Exactly<P, X> extends true
    ? AllAre<Rest, X>
    : false
  : true;
type IsTuple<Ps> = Ps extends readonly unknown[] ? (number extends Ps["length"] ? false : true) : false;
// 長さの分からない配列は、空かもしれないので、要素がすべて同じ答えに決まるときだけ言い切る
type Combine<Ps, Dominant extends Possibility, Neutral extends Possibility> =
  IsTuple<Ps> extends true
    ? AnyIs<Ps, Dominant> extends true
      ? Dominant
      : AllAre<Ps, Neutral> extends true
        ? Neutral
        : "maybe"
    : Ps extends readonly (infer P)[]
      ? Exactly<P, Neutral> extends true
        ? Neutral
        : "maybe"
      : "maybe";

type GivenOf<Fa extends Facts, F> = F extends keyof Fa["given"] ? Fa["given"][F] : "maybe";
type ChangedOn<Fa extends Facts, F, Create, Written> = F extends unknown
  ? Fa["op"] extends "create"
    ? Create extends false
      ? "no"
      : "maybe"
    : [F] extends [Written]
      ? "maybe"
      : Exactly<GivenOf<Fa, F>, "no"> extends true
        ? "no"
        : "maybe"
  : never;
type EvalAll<Cs, Fa extends Facts, Written> = { readonly [I in keyof Cs]: Evaluate<Cs[I], Fa, Written> };

// Written は前の rule が next に書きうる項目。書かれた項目は、指定していなくても変わりうる
export type Evaluate<D, Fa extends Facts, Written> = Shape extends D
  ? "maybe"
  : D extends { readonly k: "always" }
    ? "yes"
    : D extends { readonly k: "onCreate" }
      ? Fa["op"] extends "create"
        ? "yes"
        : "no"
      : D extends { readonly k: "given"; readonly f: infer F }
        ? GivenOf<Fa, F>
        : D extends { readonly k: "changed"; readonly f: infer F; readonly create: infer C }
          ? ChangedOn<Fa, F, C, Written>
          : D extends { readonly k: "not"; readonly c: infer X }
            ? Not<Evaluate<X, Fa, Written>>
            : D extends { readonly k: "and"; readonly c: infer Cs }
              ? Combine<EvalAll<Cs, Fa, Written>, "no", "yes">
              : D extends { readonly k: "or"; readonly c: infer Cs }
                ? Combine<EvalAll<Cs, Fa, Written>, "yes", "no">
                : "maybe";

// 実行時に分かっていること。written は、ここまでの rule が実際に変えた next の項目。pre を変えた rule があれば、どの項目も変わりうる
export type RuntimeFacts = {
  readonly created: boolean;
  readonly given: (f: string) => boolean;
  readonly written: (f: string) => boolean;
};

const notOf = (p: Possibility): Possibility => (p === "yes" ? "no" : p === "no" ? "yes" : "maybe");
const combine = (ps: readonly Possibility[], dominant: Possibility, neutral: Possibility): Possibility =>
  ps.includes(dominant) ? dominant : ps.every((p) => p === neutral) ? neutral : "maybe";

// Evaluate と同じ規則を、実行時の説明と実際の呼び出しに当てる。
// 型の判定は、この判定を呼び出しの型の分だけ粗くしたものになる
export const evaluate = (d: WhenDescription, facts: RuntimeFacts): Possibility => {
  if (d.kind === "always") return "yes";
  if (d.kind === "onCreate") return facts.created ? "yes" : "no";
  if (d.kind === "given") return facts.given(d.field) ? "yes" : "no";
  if (d.kind === "changed") {
    if (facts.created) return Object.hasOwn(d, "pre") ? "no" : "maybe";
    return facts.given(d.field) || facts.written(d.field) ? "maybe" : "no";
  }
  if (d.kind === "not") return notOf(evaluate(d.condition, facts));
  if (d.kind === "and")
    return combine(
      d.conditions.map((c) => evaluate(c, facts)),
      "no",
      "yes",
    );
  if (d.kind === "or")
    return combine(
      d.conditions.map((c) => evaluate(c, facts)),
      "yes",
      "no",
    );
  // 残りの next・pre・actor・手書きの関数は値を見るので、呼び出し方からは決まらない。
  // 種類を足したときも、判定を書くまでは maybe で安全側に倒れる
  return "maybe";
};
