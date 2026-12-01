import { describe as group, expect, expectTypeOf, test } from "vite-plus/test";
import { NO_CONDITION } from "../../shared/undefined-meanings.ts";
import { immutable } from "../builtin-rules.ts";
import { actor, and, changed, describe, given, next, NO_CONDITIONS, not, onCreate, or, pre } from "./builders.ts";
import { evaluate, type Evaluate, type RuntimeFacts } from "./shape.ts";
import { always } from "./step.ts";
import { describeWhen, type ShapeOf } from "./when.ts";
import { Track } from "../../definition/track.ts";

// 型の判定(Evaluate)は、builder が型に付けた形から答える。実行時の判定(evaluate)は、同じ builder が作った説明から答える。
// 2つが同じ呼び出しで同じ答えになることを、builder ごとに確かめる。型アサーションで失敗の型を絞る根拠になる
type Updated<G extends string> = {
  readonly op: "update";
  readonly given: { readonly [F in "a" | "b"]: F extends G ? "yes" : "no" };
};
type Created = { readonly op: "create"; readonly given: { readonly a: "no"; readonly b: "no" } };
const updated = (...fields: readonly string[]): RuntimeFacts => ({
  created: false,
  given: (f) => fields.includes(f),
  written: () => false,
});
const created: RuntimeFacts = { created: true, given: () => false, written: () => false };

type Item = { readonly a: number; readonly b: number };
const isPositive = (v: Item) => v.a > 0;

group("builder の形と説明は、同じ呼び出しで同じ答えになる", () => {
  test("onCreate", () => {
    expectTypeOf<Evaluate<ShapeOf<typeof onCreate>, Created, never>>().toEqualTypeOf<"yes">();
    expectTypeOf<Evaluate<ShapeOf<typeof onCreate>, Updated<never>, never>>().toEqualTypeOf<"no">();
    expect([evaluate(onCreate.description, created), evaluate(onCreate.description, updated())]).toEqual(["yes", "no"]);
  });

  test("given", () => {
    const w = given("a");
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Updated<"a">, never>>().toEqualTypeOf<"yes">();
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Updated<"b">, never>>().toEqualTypeOf<"no">();
    expect([evaluate(w.description, updated("a")), evaluate(w.description, updated("b"))]).toEqual(["yes", "no"]);
  });

  test("changed は、指定も書き換えもしていない項目なら当たらない", () => {
    const w = changed("a", NO_CONDITIONS);
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Updated<"a">, never>>().toEqualTypeOf<"maybe">();
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Updated<"b">, never>>().toEqualTypeOf<"no">();
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Updated<"b">, "a">>().toEqualTypeOf<"maybe">();
    const writtenA: RuntimeFacts = { ...updated("b"), written: (f) => f === "a" };
    expect([
      evaluate(w.description, updated("a")),
      evaluate(w.description, updated("b")),
      evaluate(w.description, writtenA),
    ]).toEqual(["maybe", "no", "maybe"]);
  });

  test("changed は、pre を条件にしたときだけ作成で当たらない", () => {
    const fromZero = changed("a", { pre: 0, next: NO_CONDITION });
    const toZero = changed("a", { pre: NO_CONDITION, next: 0 });
    expectTypeOf<Evaluate<ShapeOf<typeof fromZero>, Created, never>>().toEqualTypeOf<"no">();
    expectTypeOf<Evaluate<ShapeOf<typeof toZero>, Created, never>>().toEqualTypeOf<"maybe">();
    expect([evaluate(fromZero.description, created), evaluate(toZero.description, created)]).toEqual(["no", "maybe"]);
  });

  test("値を見る when は、呼び出し方からは決まらない", () => {
    const ws = [
      next(isPositive),
      pre(isPositive),
      actor((a: { readonly role: string }) => a.role === "ADMIN"),
      describe("x", () => true),
    ];
    expectTypeOf<Evaluate<ShapeOf<(typeof ws)[number]>, Updated<never>, never>>().toEqualTypeOf<"maybe">();
    expect(ws.map((w) => evaluate(w.description, updated()))).toEqual(["maybe", "maybe", "maybe", "maybe"]);
  });

  test("always は必ず当たる", () => {
    expectTypeOf<Evaluate<ShapeOf<typeof always>, Updated<never>, never>>().toEqualTypeOf<"yes">();
    expect(evaluate(describeWhen(always), updated())).toBe("yes");
  });

  test("and・or・not は、決まる答えだけを組み合わせる", () => {
    const both = and(not(onCreate), changed("a", NO_CONDITIONS));
    const either = or(onCreate, given("b"));
    const negated = not(given("a"));
    expectTypeOf<Evaluate<ShapeOf<typeof both>, Updated<"b">, never>>().toEqualTypeOf<"no">();
    expectTypeOf<Evaluate<ShapeOf<typeof both>, Updated<"a">, never>>().toEqualTypeOf<"maybe">();
    expectTypeOf<Evaluate<ShapeOf<typeof either>, Updated<"b">, never>>().toEqualTypeOf<"yes">();
    expectTypeOf<Evaluate<ShapeOf<typeof either>, Updated<"a">, never>>().toEqualTypeOf<"no">();
    expectTypeOf<Evaluate<ShapeOf<typeof negated>, Updated<"a">, never>>().toEqualTypeOf<"no">();
    expect([
      evaluate(both.description, updated("b")),
      evaluate(both.description, updated("a")),
      evaluate(either.description, updated("b")),
      evaluate(either.description, updated("a")),
      evaluate(negated.description, updated("a")),
    ]).toEqual(["no", "maybe", "yes", "no", "no"]);
  });

  test("immutable は、並べた項目のどれも指定も書き換えもしていなければ当たらない", () => {
    const track = new Track<"save", "item", { readonly pre: Item | null; readonly next: Item }>("save", "item");
    const w = immutable(track, ["a", "b"]).when;
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Updated<never>, never>>().toEqualTypeOf<"no">();
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Updated<"b">, never>>().toEqualTypeOf<"maybe">();
    expectTypeOf<Evaluate<ShapeOf<typeof w>, Created, never>>().toEqualTypeOf<"no">();
    expect([
      evaluate(w.description, updated()),
      evaluate(w.description, updated("b")),
      evaluate(w.description, created),
    ]).toEqual(["no", "maybe", "no"]);
  });
});
