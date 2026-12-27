import type { Action, ActionActor } from "../definition/action.ts";
import type { Model, ModelActor, Persisted } from "../definition/model.ts";
import type { Assertion } from "../port/port.ts";
import * as Result from "../shared/result.ts";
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

  static assertions<C>(s: Sealed<string, string, string, C, unknown>): readonly Assertion[] {
    // 型の上では封をした値しか渡せないが、スプレッドで作り直した値は実行時にも拒む
    if (!(#contents in s)) throw new Panic("open: not a sealed value created by a method");
    return s.#assertions;
  }

  static contents<C>(s: Sealed<string, string, string, C, unknown>): C {
    if (Sealed.assertions(s).length > 0) throw new Panic("open: assertions require openChecked");
    return s.#contents;
  }

  static checked<C, E, As>(
    this: void,
    s: Sealed<string, string, string, C, As>,
    verify: (assertion: NoInfer<As>) => Result.Result<void, E> | Result.ResultAsync<void, E>,
  ): Result.ResultAsync<C, E>;
  static async checked<C, E>(
    this: void,
    s: Sealed<string, string, string, C, unknown>,
    verify: (assertion: Assertion) => Result.Result<void, E> | Result.ResultAsync<void, E>,
  ): Result.ResultAsync<C, E> {
    for (const assertion of Sealed.assertions(s)) {
      const result = await verify({ port: assertion.port, value: structuredClone(assertion.value) });
      if (result.type !== "Success") return result;
    }
    return Result.succeed(s.#contents);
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

export const open = <C>(s: Sealed<string, string, string, C, unknown>): C => Sealed.contents(s);

export const openChecked = Sealed.checked;

export type SealedAssertions<S> = S extends { readonly [sealedAs]: { readonly assertions: infer As } } ? As : never;
