import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { expect, test } from "vite-plus/test";
import { defineModel } from "../definition/model.ts";
import { open } from "../method/seal.ts";
import { defaultFields } from "../pipeline/builtin-rules.ts";
import { rule } from "../pipeline/rule.ts";
import { ruleset } from "../pipeline/ruleset.ts";
import { changed } from "../pipeline/when/builders.ts";
import { always } from "../pipeline/when/step.ts";
import { describeWhen } from "../pipeline/when/when.ts";
import { port } from "../port/port.ts";
import { Context } from "../port/provider.ts";
import { invocationOf } from "../port/invocation.ts";
import { CREATE_NEW, NO_CONDITION, NO_UPDATE, USE_DEFAULT } from "../shared/undefined-meanings.ts";
import { modelRules } from "./model-rules.ts";

// 意思を名前で書いた呼び出しが、名前が undefined でも brand でも同じに動くことを確かめる。
// brand に差し替えて流すのは scripts/check-intents.sh
type Operator = { readonly name: string };
const actor: Operator = { name: "op" };
const item = defineModel<Operator>()({
  name: "item",
  schema: {
    key: v.object({ id: v.optional(v.string()) }),
    value: v.object({ n: v.number(), title: v.optional(v.string()) }),
    persisted: v.object({ id: v.string(), n: v.number(), title: v.string() }),
  },
});
const findItem = port("findItem").of<(id: string) => { id: string; n: number; title: string }>();
const stored = { id: "i1", n: 1, title: "old" };

const setup = () => {
  const hits: number[] = [];
  const save = ruleset(
    rule(item.onSave, {
      id: "assignId",
      description: "id を付ける",
      when: always,
      check: ({ pre }) => Result.succeed({ next: { id: pre?.id ?? "new" } }),
    }),
  )
    .add(defaultFields(item.onSave, { title: "untitled" }))
    .add(
      rule(item.onSave, {
        id: "becameTwo",
        description: "n が 2 になったら記録する",
        when: changed("n", { pre: NO_CONDITION, next: 2 }),
        check: ({ next }) => (hits.push(next.n), Result.succeed()),
      }),
    );
  const methods = modelRules(item)
    .load({ requires: { findItem }, fetch: ({ input }, { findItem }) => findItem(input.id) })
    .save(save)
    .resolveIn({ invocation: () => invocationOf(new Context([findItem.valued(stored)]), 0) });
  return { methods, hits };
};

test("create で USE_DEFAULT を書いた項目には既定値が入る", async () => {
  const { methods } = setup();
  const r = await methods.create({ input: { n: 2, title: USE_DEFAULT }, actor });
  expect(open(Result.unwrap(r).persistable).next).toEqual({ id: "new", n: 2, title: "untitled" });
});

test("update で NO_UPDATE を書いた項目は既存の値が残る", async () => {
  const { methods } = setup();
  const r = await methods.update({ input: { id: "i1", n: NO_UPDATE, title: "t" }, actor });
  expect(open(Result.unwrap(r).persistable).next).toEqual({ id: "i1", n: 1, title: "t" });
});

test("upsert で id に CREATE_NEW を書くと作成し、id を書くと更新する", async () => {
  const { methods } = setup();
  const created = await methods.upsert({ input: { id: CREATE_NEW, n: 3, title: USE_DEFAULT }, actor });
  expect(open(Result.unwrap(created).persistable).next).toEqual({ id: "new", n: 3, title: "untitled" });
  const updated = await methods.upsert({ input: { id: "i1", n: NO_UPDATE, title: "u" }, actor });
  expect(open(Result.unwrap(updated).persistable).next).toEqual({ id: "i1", n: 1, title: "u" });
});

test("changed で NO_CONDITION を書いた側は条件にならず、説明にも出ない", async () => {
  const { methods, hits } = setup();
  await methods.update({ input: { id: "i1", n: 2, title: NO_UPDATE }, actor });
  await methods.create({ input: { n: 2, title: USE_DEFAULT }, actor });
  expect(hits).toEqual([2, 2]);
  expect(describeWhen(changed("n", { pre: NO_CONDITION, next: 2 }))).toEqual({ kind: "changed", field: "n", next: 2 });
});
