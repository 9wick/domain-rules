import type { Action, ActionActor } from "../definition/action.ts";
import type { Model, ModelActor, Persisted } from "../definition/model.ts";
import type { Assertion } from "../port/port.ts";
import { Panic } from "../shared/panic.ts";

declare const sealedAs: unique symbol;

// 線路を通ったことの証明。中身は private field に持ち、メソッドが作った値だけが open できる
class Sealed<Kind extends string, Target extends string, Op extends string, C, As = Assertion> {
  declare readonly [sealedAs]: {
    readonly kind: Kind;
    readonly target: Target;
    readonly op: Op;
    readonly assertions: As;
  };
  readonly #contents: C;
  readonly #assertions: readonly Assertion[];

  constructor(contents: C, assertions: readonly Assertion[]) {
    this.#assertions = Object.freeze([...assertions]);
    this.#contents = Object.freeze(contents);
    Object.setPrototypeOf(this, null);
    Object.freeze(this);
  }

  static contents<C, As>(s: Sealed<string, string, string, C, As>): C & { readonly assertions: readonly As[] };
  static contents<C>(s: Sealed<string, string, string, C, unknown>) {
    if (!(#contents in s)) throw new Panic("open: not a sealed value created by a method");
    // リポジトリが取得した値を加工しても、再度開いたときの保存条件は変えない
    const assertions = s.#assertions.map(({ port, value }) => Object.freeze({ port, value: structuredClone(value) }));
    return Object.freeze({ ...s.#contents, assertions: Object.freeze(assertions) });
  }
}

export type Persistable<
  M extends Model,
  Op extends "create" | "update" = "create" | "update",
  Pre = Persisted<M>,
  A = ModelActor<M>,
  As = Assertion,
> = Sealed<
  "persistable",
  M["name"],
  Op,
  // create と update のどちらもありうる値は、中身の型を和にした1つの封の型にする。open は封の型から中身の型を引く
  | ("create" extends Op ? { readonly pre: null; readonly next: Readonly<Persisted<M>>; readonly actor: A } : never)
  | ("update" extends Op
      ? { readonly pre: Readonly<Pre>; readonly next: Readonly<Persisted<M>>; readonly actor: A }
      : never),
  As
>;

export type Deletable<M extends Model, Pre = Persisted<M>, A = ModelActor<M>, As = Assertion> = Sealed<
  "deletable",
  M["name"],
  "delete",
  { readonly pre: Readonly<Pre>; readonly actor: A },
  As
>;

export type Decision<Ac extends Action, T = void, A = ActionActor<Ac>, As = Assertion> = Sealed<
  "decision",
  Ac["name"],
  "decide",
  { readonly value: T; readonly actor: A },
  As
>;

export const seal = <Kind extends string, Target extends string, Op extends string, C>(
  contents: C,
  assertions: readonly Assertion[] = [],
) => new Sealed<Kind, Target, Op, C, never>(contents, assertions);

export const open = <C, As>(s: Sealed<string, string, string, C, As>) => Sealed.contents(s);

export type SealedAssertions<S> = S extends { readonly [sealedAs]: { readonly assertions: infer As } } ? As : never;
