import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { expect, expectTypeOf, test } from "vite-plus/test";
import {
  actionRules,
  always,
  alwaysAllow,
  bind,
  cached,
  clock,
  domainDefinitionKit,
  modelRules,
  open,
  openChecked,
  port,
  provide,
  rule,
  ruleset,
  assertUnchanged,
  assertedValue,
  type DomainAssertion,
} from "../src/index.ts";

const { model } = domainDefinitionKit<{ actor: string }>();
const booking = model({
  name: "booking",
  schema: {
    key: v.object({ id: v.optional(v.string()) }),
    value: v.object({ roomId: v.string() }),
    persisted: v.object({ id: v.string(), roomId: v.string() }),
  },
});
type Room = { id: string; capacity: number };
const findRoom = cached(port("findRoom").of<(id: string) => Room | null, "DOWN">());
const available = rule(booking.onSave, {
  id: "available",
  description: "部屋が見つからない予約は保留する",
  requires: { lookup: findRoom, findRoom: assertUnchanged(findRoom) },
  when: always,
  check: async ({ next }, { lookup }, { safeTry }) => {
    const first = await lookup(next.roomId);
    if (Result.isFailure(first)) return first;
    return safeTry(async function* ({ findRoom }) {
      const room = yield* findRoom(next.roomId);
      yield* findRoom(next.roomId);
      return Result.succeed({ next: { id: room?.id ?? "pending" } });
    });
  },
});
const bookings = modelRules(booking).save(ruleset(available));
const createIn = (read: (id: string) => Result.Result<Room | null, "DOWN">) =>
  bind([bookings], { providers: [provide(findRoom, read), provide.value(clock, 0)] }).booking.create;
const args = { input: { roomId: "r1" }, actor: "member" };

test("通常の参照でキャッシュした値も保存の前提になる。確認を省略できず、競合後も再確認が必要", async () => {
  const room = { id: "r1", capacity: 3 };
  const create = createIn(() => Result.succeed(room));
  const { persistable } = Result.unwrap(await create(args));
  expect(() => open(persistable)).toThrow("openChecked");
  expectTypeOf<DomainAssertion<typeof available>>().toEqualTypeOf<{
    readonly port: typeof findRoom;
    readonly value: Room;
  }>();
  const seen: DomainAssertion<typeof bookings>[] = [];
  const verify = (a: DomainAssertion<typeof bookings>) => {
    seen.push(a);
    return a.value.capacity === room.capacity ? Result.succeed() : Result.fail("CONFLICT");
  };
  expect(Result.unwrap(await openChecked(persistable, verify)).next).toEqual({ id: "r1", roomId: "r1" });
  expect(seen).toEqual([{ port: findRoom, value: { id: "r1", capacity: 3 } }]);
  for (const a of seen) a.value.capacity++;
  room.capacity++;
  expect(await openChecked(persistable, verify)).toEqual(Result.fail("CONFLICT"));
  expect(() => open(persistable)).toThrow("openChecked");
  const fresh = Result.unwrap(await create(args));
  expect(await openChecked(fresh.persistable, verify)).toMatchObject({ type: "Success" });
});

test("null は確認対象に含めず、取得失敗はルールの失敗として返る", async () => {
  const pending = Result.unwrap(await createIn(() => Result.succeed(null))(args));
  expect(open(pending.persistable).next.id).toBe("pending");
  expect(await createIn(() => Result.fail("DOWN"))(args)).toEqual(Result.fail({ step: "available", error: "DOWN" }));
});

test("load で同じ id の異なる版を読んだら、更新・削除のどちらでも一方の版だけでは通らない", async () => {
  const find = port("find").of<() => { id: string; version: number; roomId: string }>();
  const set = modelRules(booking)
    .load({
      requires: { find: assertUnchanged(find) },
      fetch: async (_, { find }) => {
        await find();
        return find();
      },
    })
    .save(ruleset(available))
    .delete(ruleset(alwaysAllow));
  let version = 0;
  const domain = bind([set], {
    providers: [
      provide(find, () => Result.succeed({ id: "b", version: ++version, roomId: "r1" })),
      provide.value(findRoom, null),
      provide.value(clock, 0),
    ],
  });
  const key = { id: "b" };
  type Expected =
    | { readonly port: typeof find; readonly value: { id: string; version: number; roomId: string } }
    | { readonly port: typeof findRoom; readonly value: Room };
  expectTypeOf<DomainAssertion<typeof domain>>().toEqualTypeOf<Expected>();
  const latest = (a: DomainAssertion<typeof domain>) => {
    const stored = assertedValue(a, find);
    return stored !== undefined && stored.version !== version ? Result.fail("STALE") : Result.succeed();
  };
  const updated = Result.unwrap(await domain.booking.update({ input: { ...key, roomId: "r1" }, actor: "op" }));
  await openChecked(updated.persistable, (a) => {
    expectTypeOf(a).toEqualTypeOf<Expected>();
    return Result.succeed();
  });
  expect(await openChecked(updated.persistable, latest)).toEqual(Result.fail("STALE"));
  const removed = Result.unwrap(await domain.booking.delete({ input: key, actor: "op" }));
  expect(await openChecked(removed.deletable, latest)).toEqual(Result.fail("STALE"));
});

test("同名の別の port は個別に確認し、どちらかが失敗すれば decision を取り出せない", async () => {
  const { action } = domainDefinitionKit<{ actor: string }>();
  const enter = action({ name: "enter", input: v.object({}) });
  const room = port("find").of<() => Room>();
  const member = port("find").of<() => Room>();
  const authorized = rule(enter.onDecide, {
    id: "authorized",
    description: "部屋と会員を確認する",
    when: always,
    requires: { room: cached(assertUnchanged(room)), member: assertUnchanged(member) },
    check: async (_, { room, member }) => {
      const r = await room();
      if (Result.isFailure(r)) return r;
      return member();
    },
  });
  const set = actionRules(enter, { rules: ruleset(authorized), output: ({ id }) => id });
  const row = { id: "a", capacity: 1 };
  const domain = bind([set], {
    providers: [provide.value(room, row), provide.value(member, row), provide.value(clock, 0)],
  });
  expectTypeOf<DomainAssertion<typeof domain>>().toEqualTypeOf<{ readonly port: typeof room; readonly value: Room }>();
  const { decision } = Result.unwrap(await domain.enter.decide({ input: {}, actor: "op" }));
  for (const missing of [room, member]) {
    const opened = await openChecked(decision, async (a) =>
      assertedValue(a, missing) !== undefined ? Result.fail("DELETED") : Result.succeed(),
    );
    expect(opened).toEqual(Result.fail("DELETED"));
  }
});

test("id がない参照も取得時の入れ子の値で確認し、通常の port は含めない", async () => {
  const settings = port("settings").of<() => { policy: { limit: number } }>();
  const plain = port("plain").of<() => { label: string }>();
  const read = rule(booking.onSave, {
    id: "read",
    description: "設定を確認する",
    requires: { settings: assertUnchanged(settings), plain },
    when: always,
    check: (_, __, { safeTry }) =>
      safeTry(async function* ({ settings, plain }) {
        const { label } = yield* plain();
        yield* settings();
        return Result.succeed({ next: { id: label } });
      }),
  });
  const config = { policy: { limit: 8 } };
  const rules = ruleset(read);
  const domain = bind([modelRules(booking).save(rules)], {
    providers: [provide.value(clock, 0), provide.value(settings, config), provide.value(plain, { label: "b" })],
  });
  type Expected = { readonly port: typeof settings; readonly value: typeof config };
  expectTypeOf<DomainAssertion<typeof rules>>().toEqualTypeOf<Expected>();
  expectTypeOf<DomainAssertion<typeof domain>>().toEqualTypeOf<Expected>();
  const { persistable } = Result.unwrap(await domain.booking.create(args));
  config.policy.limit = 2;
  const checked = await openChecked(persistable, (a) => {
    expectTypeOf(a).toEqualTypeOf<Expected>();
    expect(a.port).toBe(settings);
    expect(a.value.policy.limit).toBe(8);
    return Result.fail("CHANGED");
  });
  expect(checked).toEqual(Result.fail("CHANGED"));
});

test("同じキャッシュを共有する別の port を挟んでも各 port の確認は一度だけ", async () => {
  const raw = port("settings").of<() => { limit: number }>();
  const a = cached(raw);
  const b = cached(raw);
  const read = rule(booking.onSave, {
    id: "read",
    description: "設定を確認する",
    requires: { a: assertUnchanged(a), b: assertUnchanged(b) },
    when: always,
    check: (_, __, { safeTry }) =>
      safeTry(async function* ({ a, b }) {
        yield* a();
        yield* b();
        yield* a();
        return Result.succeed({ next: { id: "b" } });
      }),
  });
  const domain = bind([modelRules(booking).save(ruleset(read))], {
    providers: [provide.value(clock, 0), provide.value(raw, { limit: 1 })],
  });
  const { persistable } = Result.unwrap(await domain.booking.create(args));
  const seen: (typeof raw)[] = [];
  Result.unwrap(
    await openChecked(persistable, ({ port }) => {
      seen.push(port);
      return Result.succeed();
    }),
  );
  expect(seen).toHaveLength(2);
  expect(seen).toContain(a);
  expect(seen).toContain(b);
});
