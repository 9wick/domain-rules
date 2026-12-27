import * as Result from "../shared/result.ts";
import { Panic } from "../shared/panic.ts";
import type { TrackKind } from "../definition/track.ts";
import type { Invocation } from "../port/invocation.ts";
import type { AnyPort, AssertionsOf, PortNames, Ports } from "../port/port.ts";
import type { Rule } from "./rule.ts";
import { evaluate, type RuntimeFacts } from "./when/shape.ts";
import {
  describeWhen,
  type Check,
  type IsAlways,
  type ShapeOf,
  type WhenDescription,
  type WhenParam,
} from "./when/when.ts";

// rule が状態に重ねる型。何も返さない check は状態を変えない。当たらないこともある rule では、重ねない場合も残る
type Lift<V> = [V] extends [object] ? V : unknown;
export type Delta<V, W> = IsAlways<W> extends true ? Lift<V> : {} | Lift<V>;

type NextOf<S> = S extends { readonly next: infer X } ? X : never;
type Narrowing<S, O> = {
  readonly [K in keyof O]: K extends "next"
    ? { readonly [F in keyof O[K]]: F extends keyof NextOf<S> ? NextOf<S>[F] : unknown }
    : K extends keyof S
      ? S[K]
      : unknown;
};
// 状態の項目は、より狭い型にだけ変えられる。別の型に置き換えると、重ねた状態の型と実際の値がずれる。
// input は呼び出し時の意思なので変えさせない。Partial なので、狭めたつもりの値で項目が消えても型では気づけない
type NarrowGuard<S, O> = [O] extends [object]
  ? "input" extends keyof O
    ? { readonly "input given at call time cannot be changed": O }
    : O extends Narrowing<S, O>
      ? unknown
      : { readonly "state fields can only be narrowed, not replaced with another type": O }
  : unknown;

export type StepFailure<I, E> = { readonly step: I; readonly error: E };

// rule が next に書きうる項目。pre を返す rule は、比べる元の値を変えるので、どの項目も変わりうるものとして扱う
type WritesOf<V> =
  | (V extends { readonly next: infer N } ? keyof N & string : never)
  | (V extends { readonly pre: unknown } ? string : never);

// 線路に並べた rule の記録。呼び出し方から当たらない rule を見分け、その失敗を型から外すのに使う
export type RuleEntry<I, Sh, E, Wr> = {
  readonly id: I;
  readonly shape: Sh;
  readonly error: StepFailure<I, E>;
  readonly writes: Wr;
};

export type PlannedRule = {
  readonly id: string;
  readonly description: string;
  readonly when: WhenDescription;
  readonly ports: readonly string[];
};

// 線路に並べた rule。plan と ports はこれだけから作り、別々に積み上げない
type Step = {
  readonly id: string;
  readonly description: string;
  readonly when: WhenDescription;
  readonly ports: readonly AnyPort[];
};

// 使う port の名前を型の上で持つ印。bind に渡す rule の組も同じ印で持ち、bind は kind を見ずに port を引く
export declare const portNames: unique symbol;
declare const rulesetTypes: unique symbol;
declare const startState: unique symbol;

// when が状態をどう進めるか。線路は、rule の when が持つ step がこの型を満たすことを add で確かめる
type Stepper<Cur, V, E, D> = <X extends Cur>(s: X, check: Check<X, V, E>) => Promise<Result.Result<X & D, E>>;

// イベントは状態に入れず、別に溜める。後ろの rule の when や check が、前の emit のイベントを見て判断しないようにする
export type RunState<In, D, E, Ev> = <X extends In>(
  s: X,
  invocation: Invocation,
) => Promise<Result.Result<{ readonly state: X & D; readonly events: readonly Ev[] }, E>>;

// ここまでの rule が実際に変えた next の項目。pre を変えた rule があれば all
type Written = ReadonlySet<string> | "all";
type Traced<In, D, E, Ev> = <X extends In>(
  s: X,
  invocation: Invocation,
) => Promise<Result.Result<{ readonly state: X & D; readonly events: readonly Ev[]; readonly written: Written }, E>>;

const entryOf = (o: unknown, key: string): unknown =>
  typeof o === "object" && o !== null ? new Map(Object.entries(o)).get(key) : undefined;
const nextField = (s: unknown, f: string): unknown => entryOf(entryOf(s, "next"), f);

// rule の前後の状態を比べ、変わった項目を足す
const addWritten = (written: Written, before: unknown, after: unknown): Written => {
  if (written === "all" || !Object.is(entryOf(before, "pre"), entryOf(after, "pre"))) return "all";
  const next = entryOf(after, "next");
  const fields = typeof next === "object" && next !== null ? Object.keys(next) : [];
  const changed = fields.filter((f) => !Object.is(nextField(before, f), nextField(after, f)));
  return changed.length === 0 ? written : new Set([...written, ...changed]);
};

const factsOf = (s: unknown, written: Written): RuntimeFacts => {
  const input = entryOf(s, "input");
  return {
    created: entryOf(s, "pre") === null,
    given: (f) => typeof input === "object" && input !== null && Object.hasOwn(input, f),
    written: (f) => written === "all" || written.has(f),
  };
};

// 呼び出し方から当たらないと判定した rule が失敗したなら、メソッドの型から外した失敗が実際に起きたことになる。
// 型を信じた利用者の分岐をすり抜けさせないよう、ライブラリの不具合として止める
const assertReachable = (id: string, when: WhenDescription, s: unknown, written: Written): void => {
  if (evaluate(when, factsOf(s, written)) === "no") {
    throw new Panic(`rule "${id}" failed although its when cannot hold for this call`);
  }
};

// rule を先頭から順に当てる線路。rule を足すたびに、前の rule が作った状態の型を次の rule が受け取れるかを型で確かめる。
// 状態は、開始の状態に rule が重ねた型 D を足したもの。開始の状態の型は走らせる側が決め、そのまま最後まで残る
// X は並べた rule の記録 RuleEntry を並べた順に持つ
export class Ruleset<
  K extends TrackKind,
  T extends string,
  In extends {},
  D,
  E,
  PN extends string,
  Ev = never,
  X extends readonly unknown[] = [],
  As = never,
> {
  declare readonly [portNames]: PN;
  declare readonly [rulesetTypes]: {
    readonly delta: D;
    readonly error: E;
    readonly events: Ev;
    readonly entries: X;
    readonly assertions: As;
  };
  // 開始の状態の型。走らせる側の開始の状態がこの型に代入できるかを、引数の型として確かめる
  declare readonly [startState]: (s: In) => void;
  readonly kind = "ruleset";
  readonly plan: readonly PlannedRule[];
  readonly ports: readonly AnyPort[];
  readonly run: RunState<In, D, E, Ev>;

  readonly #steps: readonly Step[];
  readonly #traced: Traced<In, D, E, Ev>;

  constructor(steps: readonly Step[], traced: Traced<In, D, E, Ev>) {
    this.#steps = steps;
    this.#traced = traced;
    this.plan = steps.map((s) => ({
      id: s.id,
      description: s.description,
      when: s.when,
      ports: s.ports.map((p) => p.name),
    }));
    this.ports = steps.flatMap((s) => s.ports);
    this.run = async (s, invocation) => {
      const r = await traced(s, invocation);
      return r.type === "Failure" ? r : Result.succeed({ state: r.value.state, events: r.value.events });
    };
    Object.freeze(this);
  }

  add<I extends string, W extends WhenParam<K, In & D>, V, E2, P extends Ports, Ev2 = never>(
    r: Rule<K, T, I, In & D, W, V, E2, P, Ev2> &
      NarrowGuard<In & D, V> & {
        readonly when: { readonly step: Stepper<In & D, V, StepFailure<I, E2>, Delta<V, W>> };
      },
  ): Ruleset<
    K,
    T,
    In,
    D & Delta<V, W>,
    E | StepFailure<I, E2>,
    PN | PortNames<P>,
    Ev | Ev2,
    [...X, RuleEntry<I, ShapeOf<W>, E2, WritesOf<V>>],
    As | AssertionsOf<P>
  > {
    const previous = this.#traced;
    // r.when.step は、rule が付けた step と when 自身の step の交差型になる。add で確かめた型の方で呼ぶ
    const step: Stepper<In & D, V, StepFailure<I, E2>, Delta<V, W>> = r.when.step;
    const { event } = r;
    const when = describeWhen(r.when);
    return new Ruleset<
      K,
      T,
      In,
      D & Delta<V, W>,
      E | StepFailure<I, E2>,
      PN | PortNames<P>,
      Ev | Ev2,
      [...X, RuleEntry<I, ShapeOf<W>, E2, WritesOf<V>>],
      As | AssertionsOf<P>
    >(
      [...this.#steps, { id: r.id, description: r.description, when, ports: r.ports }],
      async <S extends In>(s0: S, invocation: Invocation) => {
        const prev = await previous(s0, invocation);
        if (prev.type === "Failure") return prev;
        const { state, events, written } = prev.value;
        const out = await step(state, async (s) => {
          const checked = await r.run(s, invocation);
          return checked.type === "Failure" ? Result.fail({ step: r.id, error: checked.error }) : checked;
        });
        if (out.type === "Failure") {
          assertReachable(r.id, when, state, written);
          return out;
        }
        // when は同期で状態だけを見るので、step が check を呼んだかどうかと同じ答えになる
        const emitted: readonly (Ev | Ev2)[] = event !== undefined && r.when(state) ? [event(state)] : [];
        return Result.succeed({
          state: out.value,
          events: [...events, ...emitted],
          written: addWritten(written, state, out.value),
        });
      },
    );
  }
}

const start = <
  K extends TrackKind,
  T extends string,
  S,
  I extends string,
  W extends WhenParam<K, S & {}>,
  V,
  E2,
  P extends Ports,
  Ev2 = never,
>(
  first: Rule<K, T, I, S & {}, W, V, E2, P, Ev2> &
    NarrowGuard<S & {}, V> & {
      readonly when: { readonly step: Stepper<S & {}, V, StepFailure<I, E2>, Delta<V, W>> };
    },
) =>
  new Ruleset<K, T, S & {}, unknown, never, never>([], async (s) =>
    Result.succeed({ state: s, events: [], written: new Set<string>() }),
  ).add<I, W, V, E2, P, Ev2>(first);

// 先頭の rule が受け取る状態から線路を始める
export const ruleset = start;

// 線路を走らせるのに要る部分。rule を足す add を含めないので、開始の状態の型だけで代入できるかが決まる
export type RunnableRuleset<In extends {}, D, E, PN extends string, Ev = never, As = unknown> = Omit<
  Ruleset<TrackKind, string, In, D, E, PN, Ev, readonly unknown[], As>,
  "add" | "kind"
>;
export type RulesetOut<R> = R extends { readonly [rulesetTypes]: { readonly delta: infer D } } ? D : never;
export type RulesetError<R> = R extends { readonly [rulesetTypes]: { readonly error: infer E } } ? E : never;
export type RulesetEntries<R> = R extends { readonly [rulesetTypes]: { readonly entries: infer X } } ? X : never;
export type RulesetEvents<R> = R extends { readonly [rulesetTypes]: { readonly events: infer Ev } } ? Ev : never;
export type RulesetPorts<R> = R extends { readonly [portNames]: infer PN } ? PN : never;

export type RulesetAssertions<R> = R extends { readonly [rulesetTypes]: { readonly assertions: infer As } }
  ? As
  : never;
