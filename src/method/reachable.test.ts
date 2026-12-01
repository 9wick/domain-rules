import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { defineModel } from "../definition/model.ts";
import { immutable } from "../pipeline/builtin-rules.ts";
import { rule } from "../pipeline/rule.ts";
import { ruleset } from "../pipeline/ruleset.ts";
import { changed, given, not, NO_CONDITIONS, onCreate } from "../pipeline/when/builders.ts";
import { always } from "../pipeline/when/step.ts";
import { whenOf } from "../pipeline/when/when.ts";
import { invocationOf } from "../port/invocation.ts";
import { port } from "../port/port.ts";
import { Context } from "../port/provider.ts";
import { modelRules } from "../rule-set/model-rules.ts";
import { Panic } from "../shared/panic.ts";
import { CREATE_NEW, NO_CONDITION, NO_UPDATE, USE_DEFAULT } from "../shared/undefined-meanings.ts";

type Operator = { readonly name: string };
const actor: Operator = { name: "op" };
const item = defineModel<Operator>()({
  name: "item",
  schema: {
    key: v.object({ id: v.optional(v.string()) }),
    value: v.object({ a: v.number(), b: v.number(), c: v.optional(v.string()) }),
    persisted: v.object({ id: v.string(), a: v.number(), b: v.number(), c: v.optional(v.string()) }),
  },
});
type Stored = { id: string; a: number; b: number; c?: string };
const findItem = port("findItem").of<(id: string) => Stored>();

const failWhen = <const I extends string>(id: I, hit: boolean) => (hit ? Result.fail(id) : Result.succeed());

const setup = (stored: Stored = { id: "i1", a: 0, b: 5 }) => {
  const save = ruleset(
    rule(item.onSave, {
      id: "assignId",
      description: "id を付ける",
      when: always,
      check: ({ pre }) => Result.succeed({ next: { id: pre?.id ?? "new" } }),
    }),
  )
    .add(
      rule(item.onSave, {
        id: "createOnly",
        description: "",
        when: onCreate,
        check: (s) => failWhen("CREATE_ONLY", s.next.a < 0),
      }),
    )
    .add(
      rule(item.onSave, {
        id: "updateOnly",
        description: "",
        when: not(onCreate),
        check: (s) => failWhen("UPDATE_ONLY", s.next.a < 0),
      }),
    )
    .add(
      rule(item.onSave, {
        id: "aGiven",
        description: "",
        when: given("a"),
        check: (s) => failWhen("A_GIVEN", s.next.a === 99),
      }),
    )
    .add(
      rule(item.onSave, {
        id: "aChanged",
        description: "",
        when: changed("a", NO_CONDITIONS),
        check: (s) => failWhen("A_CHANGED", s.next.a === 98),
      }),
    )
    .add(
      rule(item.onSave, {
        id: "aFromZero",
        description: "",
        when: changed("a", { pre: 0, next: NO_CONDITION }),
        check: (s) => failWhen("A_FROM_ZERO", s.next.a === 97),
      }),
    )
    // b が 5 なら 6 に書き換える。b を指定しなくても、後ろの changed("b") が当たりうる
    .add(
      rule(item.onSave, {
        id: "rewriteB",
        description: "",
        when: always,
        check: (s) => Result.succeed({ next: { b: s.next.b === 5 ? 6 : s.next.b } }),
      }),
    )
    .add(
      rule(item.onSave, {
        id: "bChanged",
        description: "",
        when: changed("b", NO_CONDITIONS),
        check: (s) => failWhen("B_CHANGED", s.next.b === 6),
      }),
    )
    .add(immutable(item.onSave, ["a"]));
  return modelRules(item)
    .load({ requires: { findItem }, fetch: ({ input }, { findItem }) => findItem(input.id) })
    .save(save)
    .resolveIn({ invocation: () => invocationOf(new Context([findItem.valued(stored)]), 0) });
};
const methods = setup();
type StepOf<R> = Extract<
  Awaited<R>,
  { readonly type: "Failure"; readonly error: { readonly step: string } }
>["error"]["step"];
type Always = "input" | "assignId" | "rewriteB";

// 値と意思のどちらもありうる型にする
const either = <T>(v: T): T | NO_UPDATE => v;
const idOrNew = (id: string): string | CREATE_NEW => id;

describe("呼び出し方で当たらない rule の失敗は、メソッドの型に入らない", () => {
  test("update で指定しなかった項目の変化を条件にした rule は外れ、書き換えられうる項目の rule は残る", async () => {
    const r = await methods.update({ input: { id: "i1", a: NO_UPDATE, b: NO_UPDATE, c: NO_UPDATE }, actor });
    expectTypeOf<StepOf<typeof r>>().toEqualTypeOf<Always | "load" | "updateOnly" | "bChanged">();
  });

  test("update で指定した項目の rule は残る", async () => {
    const r = await methods.update({ input: { id: "i1", a: 1, b: NO_UPDATE, c: NO_UPDATE }, actor });
    expectTypeOf<StepOf<typeof r>>().toEqualTypeOf<
      Always | "load" | "updateOnly" | "aGiven" | "aChanged" | "aFromZero" | "bChanged" | "immutable"
    >();
  });

  test("値と NO_UPDATE のどちらもありうる型の項目は、指定したかもしれないものとして残す", async () => {
    const r = await methods.update({ input: { id: "i1", a: either(1), b: NO_UPDATE, c: NO_UPDATE }, actor });
    expectTypeOf<StepOf<typeof r>>().toEqualTypeOf<
      Always | "load" | "updateOnly" | "aGiven" | "aChanged" | "aFromZero" | "bChanged" | "immutable"
    >();
  });

  test("create では、作成後だけの rule と pre を条件にした changed が外れる", async () => {
    const r = await methods.create({ input: { a: 1, b: 2, c: USE_DEFAULT }, actor });
    expectTypeOf<StepOf<typeof r>>().toEqualTypeOf<Always | "createOnly" | "aGiven" | "aChanged" | "bChanged">();
  });

  test("upsert は id の書き方で create か update の判定になり、どちらもありうれば両方を残す", async () => {
    const created = await methods.upsert({ input: { id: CREATE_NEW, a: 1, b: 2, c: USE_DEFAULT }, actor });
    const updated = await methods.upsert({ input: { id: "i1", a: NO_UPDATE, b: NO_UPDATE, c: NO_UPDATE }, actor });
    const unknown = await methods.upsert({ input: { id: idOrNew("i1"), a: 1, b: 2, c: "x" }, actor });
    expectTypeOf<StepOf<typeof created>>().toEqualTypeOf<
      Always | "load" | "createOnly" | "aGiven" | "aChanged" | "bChanged"
    >();
    expectTypeOf<StepOf<typeof updated>>().toEqualTypeOf<Always | "load" | "updateOnly" | "bChanged">();
    expectTypeOf<StepOf<typeof unknown>>().toEqualTypeOf<
      Always | "load" | "createOnly" | "updateOnly" | "aGiven" | "aChanged" | "aFromZero" | "bChanged" | "immutable"
    >();
  });

  test("型にない項目は型エラーのまま", async () => {
    // @ts-expect-error extra は model にない。型を通さずに渡すと input の失敗になる
    const r = await methods.update({ input: { id: "i1", a: NO_UPDATE, b: NO_UPDATE, c: NO_UPDATE, extra: 1 }, actor });
    expect(Result.unwrapError(r)).toMatchObject({ step: "input" });
  });
});

describe("実行時", () => {
  test("前の rule が書き換えた項目は、指定していなくても changed が当たり、その失敗を返す", async () => {
    const r = await setup().update({ input: { id: "i1", a: NO_UPDATE, b: NO_UPDATE, c: NO_UPDATE }, actor });
    expect(Result.unwrapError(r)).toEqual({ step: "bChanged", error: "B_CHANGED" });
  });

  test("呼び出し方から当たらないと判定した rule が失敗したら、型を外れた失敗を返さずに Panic で止める", async () => {
    // 説明は given("a") なのに、関数はいつも当たる。説明と関数が食い違うライブラリの不具合を作る
    const lying = whenOf<"save", unknown, { readonly k: "given"; readonly f: "a" }>(
      { kind: "given", field: "a" },
      () => true,
    );
    const methods = modelRules(item)
      .load({ requires: { findItem }, fetch: ({ input }, { findItem }) => findItem(input.id) })
      .save(
        ruleset(
          rule(item.onSave, {
            id: "assignId",
            description: "id を付ける",
            when: always,
            check: ({ pre }) => Result.succeed({ next: { id: pre?.id ?? "new" } }),
          }),
        ).add(rule(item.onSave, { id: "lying", description: "", when: lying, check: () => Result.fail("LIE") })),
      )
      .resolveIn({
        invocation: () => invocationOf(new Context([findItem.valued({ id: "i1", a: 0, b: 0 })]), 0),
      });
    await expect(
      methods.update({ input: { id: "i1", a: NO_UPDATE, b: NO_UPDATE, c: NO_UPDATE }, actor }),
    ).rejects.toThrow(Panic);
    // 指定したときは当たりうるので、失敗をそのまま返す
    const r = await methods.update({ input: { id: "i1", a: 1, b: NO_UPDATE, c: NO_UPDATE }, actor });
    expect(Result.unwrapError(r)).toEqual({ step: "lying", error: "LIE" });
  });
});
