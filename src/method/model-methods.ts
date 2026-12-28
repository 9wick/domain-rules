import * as Result from "../shared/result.ts";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { DeleteState, Model, OptionalKeys, SaveState, ValueOf } from "../definition/model.ts";
import type { Invocation } from "../port/invocation.ts";
import { Panic } from "../shared/panic.ts";
import { CREATE_NEW, NO_UPDATE, USE_DEFAULT, type Intended } from "../shared/undefined-meanings.ts";
import type { Args, BindCtx } from "./context.ts";
import { reachable, type CreateFacts, type ReachableFailure, type UpdateFacts, type UpsertFacts } from "./reachable.ts";
import { seal, type Deletable, type Persistable } from "./seal.ts";
import {
  checkWhole,
  inputFailure,
  pickEntries,
  unknownKeys,
  validatePartial,
  validateWhole,
  without,
  withoutKey,
  type InputFailure,
  type State,
} from "./validate.ts";

export type LoadFailureOf<LE> = { readonly step: "load"; readonly error: LE };

// 取得ステップに渡す入力。key の schema で検証した key に、識別子の id が必ず入る
export type LoadInput<KO extends { readonly id?: unknown }> = Readonly<KO> & {
  readonly id: NonNullable<KO["id"]>;
};

// 既存の値を取る取得ステップ。見つからないときにどう失敗するかは、取得ステップを書く利用者が決める
export type LoadRun<KO extends { readonly id?: unknown }, Act, Pre, LE> = {
  readonly run: (args: Args<LoadInput<KO>, Act>, invocation: Invocation) => Promise<Result.Result<Pre, LE>>;
};

// 線路を走らせるのに要る部分。保存の線路は、最後の next が永続化の型になっていることを返り値の型で約束する
export type SaveRun<Pre, Next, P, Act, A, E, Ev> = {
  readonly run: (
    s: SaveState<Pre | null, Next, Act>,
    invocation: Invocation,
  ) => Promise<
    Result.Result<{ readonly state: { readonly next: P; readonly actor: A }; readonly events: readonly Ev[] }, E>
  >;
};
export type DeleteRun<Pre, Key, Act, A, E, Ev> = {
  readonly run: (
    s: DeleteState<Pre, Key, Act>,
    invocation: Invocation,
  ) => Promise<Result.Result<{ readonly state: { readonly actor: A }; readonly events: readonly Ev[] }, E>>;
};

// メソッドの成功の値。封をした値と、封をしないイベントを並べる。イベントは配送する側が open せずに読む
export type Saved<S, Ev> = { readonly persistable: S; readonly events: readonly Ev[] };
export type Removed<S, Ev> = { readonly deletable: S; readonly events: readonly Ev[] };

type IdOf<KI> = NonNullable<Partial<KI>["id" & keyof Partial<KI>]>;
// update と delete は既存の値を id で指すので、key の id だけは必須にする
type WithId<KI> = Omit<KI, "id"> & { readonly id: IdOf<KI> };
// create は id を受け取らず、key と value の全体を受け取る。value の省略できる項目は既定に任せられる
// Omit と Pick は union の共通の項目しか見ないので、value が union なら分岐ごとに組み替える
type CreateValue<VI> = VI extends unknown
  ? Omit<VI, OptionalKeys<VI>> & Intended<Pick<VI, OptionalKeys<VI>>, USE_DEFAULT>
  : never;
type CreateInput<KI, VI> = Omit<KI, "id"> & CreateValue<VI>;
// update は key で既存の値を指し、value は項目ごとに新しい値か、変えないかを受け取る。
// 作成のあとに変えられない項目 IF は書けない。その項目を持つ変数を渡しても型エラーになるよう never にする
type UpdateInput<KI, VI, IF extends string> = WithId<KI> &
  (VI extends unknown ? Intended<Omit<VI, IF>, NO_UPDATE> & { readonly [K in IF & keyof VI]?: never } : never);
type UpsertInput<KI, VI, IF extends string> =
  | (CreateInput<KI, VI> & Intended<{ readonly id: never }, CREATE_NEW>)
  | UpdateInput<KI, VI, IF>;

// 入力の型を引数から推論すると、型にない項目を渡しても型エラーにならない。型にない項目を never にして止める
type Exact<In, Allowed> = In & { readonly [K in Exclude<keyof In, keyof Allowed>]: never };
// 保存のメソッドは入力の型を受け取り、その呼び出し方で当たりうる rule の失敗だけを返す型にする。Es は保存の線路の rule の記録
export type CreateMethod<
  N extends string,
  KI,
  KO,
  VI,
  VO,
  P,
  Act,
  IF extends string,
  A,
  E,
  Ev,
  Es = readonly unknown[],
  As = never,
> = <const In extends CreateInput<KI, VI>>(
  args: Args<Exact<In, CreateInput<KI, VI>>, Act>,
) => Result.ResultAsync<
  Saved<Persistable<Model<N, KI, KO, VI, VO, P, Act, IF>, "create", P, A, As>, Ev>,
  InputFailure | ReachableFailure<Es, E, CreateFacts<In>>
>;
export type UpdateMethod<
  N extends string,
  KI,
  KO,
  VI,
  VO,
  P,
  Act,
  IF extends string,
  Pre,
  A,
  E,
  LE,
  Ev,
  Es = readonly unknown[],
  As = never,
> = <const In extends UpdateInput<KI, VI, IF>>(
  args: Args<Exact<In, UpdateInput<KI, VI, IF>>, Act>,
) => Result.ResultAsync<
  Saved<Persistable<Model<N, KI, KO, VI, VO, P, Act, IF>, "update", Pre, A, As>, Ev>,
  InputFailure | LoadFailureOf<LE> | ReachableFailure<Es, E, UpdateFacts<In>>
>;
export type UpsertMethod<
  N extends string,
  KI,
  KO,
  VI,
  VO,
  P,
  Act,
  IF extends string,
  Pre,
  A,
  E,
  LE,
  Ev,
  Es = readonly unknown[],
  As = never,
> = <const In extends UpsertInput<KI, VI, IF>>(
  args: Args<Exact<In, UpsertInput<KI, VI, IF>>, Act>,
) => Result.ResultAsync<
  Saved<Persistable<Model<N, KI, KO, VI, VO, P, Act, IF>, "create" | "update", Pre, A, As>, Ev>,
  InputFailure | LoadFailureOf<LE> | ReachableFailure<Es, E, UpsertFacts<In>>
>;
export type DeleteMethod<N extends string, KI, KO, VI, VO, P, Act, IF extends string, Pre, A, E, LE, Ev, As = never> = (
  args: Args<WithId<KI>, Act>,
) => Result.ResultAsync<
  Removed<Deletable<Model<N, KI, KO, VI, VO, P, Act, IF>, Pre, A, As>, Ev>,
  InputFailure | LoadFailureOf<LE> | E
>;

type AnyModel<KO, VO> = Model<string, unknown, KO, unknown, VO>;

// 線路の input は呼び出し側が指定した項目だけを持つ。値は next から取り、key と差分を重ねた型を next の型のまま保つ
const pickFrom = <T extends object>(value: T, keys: readonly string[]): Partial<T> => {
  const out: Partial<T> = {};
  for (const k in value) if (keys.includes(k)) out[k] = value[k];
  return out;
};

const saveWith = async <Pre, Next, P, Act, A, E, Ev>(
  rules: SaveRun<Pre, Next, P, Act, A, E, Ev>,
  inv: Invocation,
  pre: Pre | null,
  next: Next,
  input: Partial<Next>,
  actor: Act,
) => {
  const r = await rules.run({ pre, next, input: Object.freeze({ ...input }), actor, now: inv.now }, inv);
  if (r.type === "Failure") return r;
  const { state, events } = r.value;
  return Result.succeed({
    sealed: { next: Object.freeze(state.next), actor: state.actor },
    events: Object.freeze([...events]),
  });
};

// 検証の問題は key と value の分をまとめて1つの input の失敗にする
const failedIssues = (
  ...rs: readonly (StandardSchemaV1.Issue[] | Result.Result<unknown, StandardSchemaV1.Issue[]>)[]
): StandardSchemaV1.Issue[] => rs.flatMap((r) => (Array.isArray(r) ? r : r.type === "Failure" ? r.error : []));

// 変えないこと(NO_UPDATE)を書いた項目は、送っていないのと同じ
const immutableGiven = (input: State, fields: readonly string[]): StandardSchemaV1.Issue[] =>
  fields
    .filter((f) => Object.hasOwn(input, f) && input[f] !== NO_UPDATE)
    .map((f) => ({ message: `field is immutable after creation: ${f}`, path: [f] }));

const withoutKeys = (input: State, keys: readonly string[]): State =>
  Object.fromEntries(Object.entries(input).filter(([k]) => !keys.includes(k)));

const fieldOf = (o: object, f: string): unknown => new Map(Object.entries(o)).get(f);

// 入力からは変えられないので、ここで違うのは rule が next を書き換えたときだけ。domain のコードの誤りなので Panic にする
const assertKept = (name: string, fields: readonly string[], pre: object, next: object): void => {
  const changed = fields.filter((f) => !Object.is(fieldOf(pre, f), fieldOf(next, f)));
  if (changed.length > 0)
    throw new Panic(`${name}: rules changed fields immutable after creation: ${changed.join(", ")}`);
};

const isEntry = (model: AnyModel<unknown, unknown>, key: string) =>
  Object.hasOwn(model.entries.key, key) || Object.hasOwn(model.entries.value, key);

const createIn = async <N extends string, KI, KO, VI, VO, P, Act, IF extends string, A, E, Ev>(
  ctx: BindCtx,
  model: Model<N, KI, KO, VI, VO, P, Act, IF>,
  rules: SaveRun<never, ValueOf<KO, VO>, P, Act, A, E, Ev>,
  input: State,
  actor: Act,
) => {
  const { key, value } = model.schema;
  const unknown = unknownKeys(input, (k) => k !== "id" && isEntry(model, k));
  const k = await validateWhole(key, pickEntries(model.entries.key, input));
  const v = await validateWhole(value, without(pickEntries(model.entries.value, input), USE_DEFAULT));
  const issues = failedIssues(unknown, k, v);
  if (issues.length > 0 || k.type === "Failure" || v.type === "Failure") return Result.fail(inputFailure(issues));
  const next: ValueOf<KO, VO> = { ...k.value, ...v.value };
  const inv = ctx.invocation();
  const r = await saveWith(rules, inv, null, next, next, actor);
  if (r.type === "Failure") return r;
  return Result.succeed({
    persistable: seal<
      "persistable",
      N,
      "create",
      { readonly pre: null; readonly next: Readonly<P>; readonly actor: A }
    >({ pre: null, ...r.value.sealed }, inv.assertions),
    events: r.value.events,
  });
};

// update と delete の入力を、取得の前に検証する。不正な入力では DB を引かない。
// key 以外の項目の検証結果 rest も受け取り、key の問題とまとめて1つの input の失敗にする
const parseKeyed = <KO extends { readonly id?: unknown }, Rest>(
  key: Result.Result<KO, StandardSchemaV1.Issue[]>,
  rest: Result.Result<Rest, StandardSchemaV1.Issue[]>,
  unknown: readonly StandardSchemaV1.Issue[],
): Result.Result<{ readonly key: LoadInput<KO>; readonly rest: Rest }, InputFailure> => {
  if (key.type === "Failure" || rest.type === "Failure" || unknown.length > 0) {
    return Result.fail(inputFailure(failedIssues([...unknown], rest, key)));
  }
  const { id } = key.value;
  if (id === undefined || id === null) return Result.fail(inputFailure([{ message: "id is required", path: ["id"] }]));
  return Result.succeed({ key: { ...key.value, id }, rest: rest.value });
};

const loadByKey = async <KO extends { readonly id?: unknown }, Act, Pre, LE>(
  ctx: BindCtx,
  load: LoadRun<KO, Act, Pre, LE>,
  key: LoadInput<KO>,
  actor: Act,
) => {
  const inv = ctx.invocation();
  const pre = await load.run({ input: key, actor }, inv);
  if (pre.type === "Failure") return Result.fail<LoadFailureOf<LE>>({ step: "load", error: pre.error });
  return Result.succeed({ inv, pre: pre.value });
};

// 更新では、既存の値に差分を重ねて next にし、create と同じく value の schema 全体で確かめる。
// key の項目は既存の値のまま残す。その key で取得したので、入力の key と同じ値になる
const updateIn = async <
  N extends string,
  KI,
  KO extends { readonly id?: unknown },
  VI,
  VO,
  P,
  Act,
  IF extends string,
  Pre extends ValueOf<KO, VO>,
  LE,
  A,
  E,
  Ev,
>(
  ctx: BindCtx,
  model: Model<N, KI, KO, VI, VO, P, Act, IF>,
  load: LoadRun<KO, Act, Pre, LE>,
  rules: SaveRun<Pre, ValueOf<KO, VO>, P, Act, A, E, Ev>,
  input: State,
  actor: Act,
) => {
  const { key, value } = model.schema;
  const { immutableFields } = model;
  const mutable = withoutKeys(input, immutableFields);
  const parsed = parseKeyed(
    await validateWhole(key, pickEntries(model.entries.key, mutable)),
    await validatePartial(model.entries.value, pickEntries(model.entries.value, mutable)),
    [...unknownKeys(input, (k) => isEntry(model, k)), ...immutableGiven(input, immutableFields)],
  );
  if (parsed.type === "Failure") return parsed;
  const { key: keyed, rest: patch } = parsed.value;
  const existing = await loadByKey(ctx, load, keyed, actor);
  if (existing.type === "Failure") return existing;
  const { inv, pre } = existing.value;
  const base: ValueOf<KO, VO> = pre;
  const next: ValueOf<KO, VO> = { ...base, ...patch };
  const whole = await checkWhole(value, pickEntries(model.entries.value, next));
  if (whole.type === "Failure") return whole;
  const given = pickFrom(next, [...Object.keys(keyed), ...Object.keys(patch)]);
  const r = await saveWith(rules, inv, pre, next, given, actor);
  if (r.type === "Failure") return r;
  assertKept(model.name, immutableFields, pre, r.value.sealed.next);
  return Result.succeed({
    persistable: seal<
      "persistable",
      N,
      "update",
      { readonly pre: Readonly<Pre>; readonly next: Readonly<P>; readonly actor: A }
    >({ pre: Object.freeze({ ...pre }), ...r.value.sealed }, inv.assertions),
    events: r.value.events,
  });
};

export const createMethod =
  <N extends string, KI, KO, VI, VO, P, Act, IF extends string, A, E, Ev, Es, As = never>(
    model: Model<N, KI, KO, VI, VO, P, Act, IF>,
    rules: SaveRun<never, ValueOf<KO, VO>, P, Act, A, E, Ev>,
  ): ((ctx: BindCtx) => CreateMethod<N, KI, KO, VI, VO, P, Act, IF, A, E, Ev, Es, As>) =>
  (ctx) =>
  async ({ input, actor }) =>
    reachable(await createIn(ctx, model, rules, input, actor));

export const updateMethod =
  <
    N extends string,
    KI,
    KO extends { readonly id?: unknown },
    VI,
    VO,
    P,
    Act,
    IF extends string,
    Pre extends ValueOf<KO, VO>,
    LE,
    A,
    E,
    Ev,
    Es,
    As = never,
  >(
    model: Model<N, KI, KO, VI, VO, P, Act, IF>,
    load: LoadRun<KO, Act, Pre, LE>,
    rules: SaveRun<Pre, ValueOf<KO, VO>, P, Act, A, E, Ev>,
  ): ((ctx: BindCtx) => UpdateMethod<N, KI, KO, VI, VO, P, Act, IF, Pre, A, E, LE, Ev, Es, As>) =>
  (ctx) =>
  async ({ input, actor }) =>
    reachable(await updateIn(ctx, model, load, rules, input, actor));

// input に id がなければ新規作成、あれば更新する
export const upsertMethod =
  <
    N extends string,
    KI,
    KO extends { readonly id?: unknown },
    VI,
    VO,
    P,
    Act,
    IF extends string,
    Pre extends ValueOf<KO, VO>,
    LE,
    A,
    E,
    Ev,
    Es,
    As = never,
  >(
    model: Model<N, KI, KO, VI, VO, P, Act, IF>,
    load: LoadRun<KO, Act, Pre, LE>,
    rules: SaveRun<Pre, ValueOf<KO, VO>, P, Act, A, E, Ev>,
  ): ((ctx: BindCtx) => UpsertMethod<N, KI, KO, VI, VO, P, Act, IF, Pre, A, E, LE, Ev, Es, As>) =>
  (ctx) =>
  async ({ input, actor }) => {
    const fields: State = input;
    return reachable(
      fields["id"] === CREATE_NEW
        ? await createIn(ctx, model, rules, withoutKey(fields, "id"), actor)
        : await updateIn(ctx, model, load, rules, fields, actor),
    );
  };

export const deleteMethod =
  <
    N extends string,
    KI,
    KO extends { readonly id?: unknown },
    VI,
    VO,
    P,
    Act,
    IF extends string,
    Pre extends ValueOf<KO, VO>,
    LE,
    A,
    E,
    Ev,
    As = never,
  >(
    model: Model<N, KI, KO, VI, VO, P, Act, IF>,
    load: LoadRun<KO, Act, Pre, LE>,
    rules: DeleteRun<Pre, KO, Act, A, E, Ev>,
  ): ((ctx: BindCtx) => DeleteMethod<N, KI, KO, VI, VO, P, Act, IF, Pre, A, E, LE, Ev, As>) =>
  (ctx) =>
  async ({ input, actor }) => {
    const { key } = model.schema;
    const fields: State = input;
    const parsed = parseKeyed(
      await validateWhole(key, pickEntries(model.entries.key, fields)),
      Result.succeed(undefined),
      unknownKeys(fields, (k) => Object.hasOwn(model.entries.key, k)),
    );
    if (parsed.type === "Failure") return parsed;
    const keyed = parsed.value.key;
    const existing = await loadByKey(ctx, load, keyed, actor);
    if (existing.type === "Failure") return existing;
    const { inv, pre } = existing.value;
    const r = await rules.run({ pre, next: null, input: Object.freeze({ ...keyed }), actor, now: inv.now }, inv);
    if (r.type === "Failure") return r;
    return Result.succeed({
      deletable: seal<"deletable", N, "delete", { readonly pre: Readonly<Pre>; readonly actor: A }>(
        {
          pre: Object.freeze({ ...pre }),
          actor: r.value.state.actor,
        },
        inv.assertions,
      ),
      events: Object.freeze([...r.value.events]),
    });
  };
