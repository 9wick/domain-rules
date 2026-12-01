import type { TrackKind } from "../../definition/track.ts";
import type { ByValue } from "../../shared/by-value.ts";
import { NO_CONDITION, type Intended } from "../../shared/undefined-meanings.ts";
import {
  describeWhen,
  whenOf,
  type AnyWhen,
  type CombinedKinds,
  type CombinedNeed,
  type Match,
  type ShapesOf,
  type When,
} from "./when.ts";
import type { Shape } from "./shape.ts";

export const onCreate = whenOf<"save", { readonly pre: unknown }, { readonly k: "onCreate" }>(
  { kind: "onCreate" },
  (s) => s.pre === null,
);

type Fields<F extends string> = { readonly [P in F]: unknown };
// 変化は Object.is で判定するので、比べる項目は値で比べられるものに限る。配列や object の項目は別参照なら中身が同じでも変化と判定されるので、型エラーにする
type ComparedFields<F extends string> = { readonly [P in F]: ByValue };
type Changed<F extends string> = { readonly pre: ComparedFields<F> | null; readonly next: ComparedFields<F> };

const fieldOf = <F extends string>(o: ComparedFields<F>, field: F): ByValue => o[field];
const matches = (m: Match | NO_CONDITION, v: unknown) => m === NO_CONDITION || Object.is(m, v);

type Conditions = Intended<{ readonly pre: Match; readonly next: Match }, NO_CONDITION>;
export const NO_CONDITIONS = { pre: NO_CONDITION, next: NO_CONDITION } as const satisfies Conditions;
// 省けるかどうかは NO_CONDITION の型で変わるので、どちらの型でも同じ書き方で読む
const conditionsOf = (args: readonly (Conditions | undefined)[]): Conditions => args[0] ?? NO_CONDITIONS;
// pre を条件にすると、作成(pre が null)では当たらない
type CreatableOn<C> = C extends { readonly pre: infer P } ? (NO_CONDITION extends P ? true : false) : true;

type ChangedShape<F, C> = { readonly k: "changed"; readonly f: F; readonly create: CreatableOn<C> };

export const changed = <const F extends string, const C extends Conditions = typeof NO_CONDITIONS>(
  field: F,
  // NO_CONDITION が undefined のあいだは、条件をまとめて省ける
  ...args: undefined extends NO_CONDITION ? [values?: C] : [values: C]
): When<"save", Changed<F>, ChangedShape<F, C>> => {
  const values = conditionsOf(args);
  return whenOf<"save", Changed<F>, ChangedShape<F, C>>(
    {
      kind: "changed",
      field,
      ...(values.pre === NO_CONDITION ? {} : { pre: values.pre }),
      ...(values.next === NO_CONDITION ? {} : { next: values.next }),
    },
    (s: Changed<F>) => {
      const after = fieldOf(s.next, field);
      if (s.pre === null) return values.pre === NO_CONDITION && matches(values.next, after);
      const before = fieldOf(s.pre, field);
      return !Object.is(before, after) && matches(values.pre, before) && matches(values.next, after);
    },
  );
};

// 値が変わったかではなく、呼び出し時にその項目を指定したかを見る。null を指定したときも当たる。
// input は項目がすべて省略可能で項目名を確かめられないので、保存なら next、削除なら pre に項目があることを求めて、model にない項目名を型エラーにする
type Given<F extends string> = { readonly input: object } & (
  | { readonly next: Fields<F> }
  | { readonly pre: Fields<F> }
);
export const given = <const F extends string>(
  field: F,
): When<"save" | "delete", Given<F>, { readonly k: "given"; readonly f: F }> =>
  whenOf<"save" | "delete", Given<F>, { readonly k: "given"; readonly f: F }>({ kind: "given", field }, (s) =>
    Object.hasOwn(s.input, field),
  );

export const next = <V>(predicate: (v: V) => boolean): When<"save", { readonly next: V }> =>
  whenOf({ kind: "next" }, (s: { readonly next: V }) => predicate(s.next));

export const pre = <V>(predicate: (v: V) => boolean): When<"save" | "delete", { readonly pre: V | null }> =>
  whenOf({ kind: "pre" }, (s: { readonly pre: V | null }) => s.pre !== null && predicate(s.pre));

// actor の型は述語の引数から決まる
export const actor = <A, S = unknown>(predicate: (a: A, s: S) => boolean): When<TrackKind, { readonly actor: A } & S> =>
  whenOf({ kind: "actor" }, (s: { readonly actor: A } & S) => predicate(s.actor, s));

// 並べた when がどれも、まとめた状態を受け取れることを引数の型で求める。呼び出す側の型で確かめるので、中では型を消さずに呼べる
type Combinable<Ws> = Ws & readonly ((s: CombinedNeed<Ws>) => boolean)[];

export const and = <const Ws extends readonly AnyWhen[]>(
  ...ws: Combinable<Ws>
): When<CombinedKinds<Ws>, CombinedNeed<Ws>, { readonly k: "and"; readonly c: ShapesOf<Ws> }> => {
  const tests: readonly ((s: CombinedNeed<Ws>) => boolean)[] = ws;
  return whenOf<CombinedKinds<Ws>, CombinedNeed<Ws>, { readonly k: "and"; readonly c: ShapesOf<Ws> }>(
    { kind: "and", conditions: ws.map(describeWhen) },
    (s) => tests.every((w) => w(s)),
  );
};

export const or = <const Ws extends readonly AnyWhen[]>(
  ...ws: Combinable<Ws>
): When<CombinedKinds<Ws>, CombinedNeed<Ws>, { readonly k: "or"; readonly c: ShapesOf<Ws> }> => {
  const tests: readonly ((s: CombinedNeed<Ws>) => boolean)[] = ws;
  return whenOf<CombinedKinds<Ws>, CombinedNeed<Ws>, { readonly k: "or"; readonly c: ShapesOf<Ws> }>(
    { kind: "or", conditions: ws.map(describeWhen) },
    (s) => tests.some((w) => w(s)),
  );
};

export const not = <K extends TrackKind, N, D extends Shape>(
  w: When<K, N, D>,
): When<K, N, { readonly k: "not"; readonly c: D }> =>
  whenOf<K, N, { readonly k: "not"; readonly c: D }>({ kind: "not", condition: describeWhen(w) }, (s) => !w(s));

export const describe = <S>(description: string, f: (s: S) => boolean): When<TrackKind, S> =>
  whenOf({ kind: "custom", description }, f);
