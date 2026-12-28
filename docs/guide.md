# 利用ガイド

このガイドでは、ブログ記事ドメイン（[test/blog/domain.ts](../test/blog/domain.ts)）を題材に、`domain-rules` の各 API の使い方を順を追って説明します。

## 目次

- [ドメインを定義する道具を受け取る (`domainDefinitionKit`)](#ドメインを定義する道具を受け取る-domaindefinitionkit)
- [モデルを定義する (`model`)](#モデルを定義する-model)
- [操作フェーズと状態型 (`onSave` / `onDelete` / `onDecide`)](#操作フェーズと状態型-onsave--ondelete--ondecide)
- [外部依存を宣言する (`port` / `cached`)](#外部依存を宣言する-port--cached)
- [ルールを定義する (`rule`)](#ルールを定義する-rule)
- [適用条件を書く (`when`)](#適用条件を書く-when)
- [確認済みの値で型を昇格させる](#確認済みの値で型を昇格させる)
- [モデルのルール定義を組み立てる (`modelRules`)](#モデルのルール定義を組み立てる-modelrules)
- [永続化を伴わない操作を定義する (`action` / `actionRules`)](#永続化を伴わない操作を定義する-action--actionrules)
- [条件に応じてイベントを発行する (`emit`)](#条件に応じてイベントを発行する-emit)
- [実装を注入する (`provide` / `bind`) とテスト](#実装を注入する-provide--bind-とテスト)
- [実行時の挙動と失敗の型 (`create` / `update` / `delete` / `decide`)](#実行時の挙動と失敗の型-create--update--delete--decide)
- [検証済みの値を取り出す (`open`)](#検証済みの値を取り出す-open)
- [ルール構成を確認する (`plan`)](#ルール構成を確認する-plan)
- [ライブラリの外で組み合わせて実現する](#ライブラリの外で組み合わせて実現する)

---

## ドメインを定義する道具を受け取る (`domainDefinitionKit`)

`domainDefinitionKit` は、メソッドを呼ぶ操作者 (`actor`) の型を 1 回だけ決め、その型を使う `model` / `action` / `actor` を返します。各線路の状態の `actor`、メソッドの引数の `actor`、`Persistable` などの既定の `actor` の型は、すべてここで決めた型になります。`actor` の型を model や rule ごとに書く必要はありません。

```ts
import { domainDefinitionKit } from "domain-rules";

export type AppActor = { readonly id: UserId; readonly role: "GUEST" | "MEMBER" | "ADMIN" };

export const { model, action, actor } = domainDefinitionKit<{ actor: AppActor }>();
```

返すのは domain を定義するための道具で、domain そのものではありません。domain 層へのアクセス obj は、定義を [`bind`](#実装を注入する-provide--bind-とテスト) に渡して作ります。グローバルな型の登録は使わないので、1 つのアプリケーションの中で `actor` の型が違うドメインを複数定義できます。

---

## モデルを定義する (`model`)

`model` は、モデルを特定する key のスキーマ、モデルが持つ value のスキーマ、永続化後のスキーマを定義します。`domainDefinitionKit` が返した `model` を使います。

```ts
import * as v from "valibot";
import type { Persisted, Value } from "domain-rules";

export const ArticleIdSchema = v.pipe(v.string(), v.startsWith("art_"), v.brand("ArticleId"));
export const ArticleIdExistedSchema = v.pipe(ArticleIdSchema, v.brand("ArticleIdExisted"));
export const ArticleIdNewSchema = v.pipe(ArticleIdSchema, v.brand("ArticleIdNew"));

export const ArticleStatusSchema = v.picklist(["DRAFT", "PUBLISHED", "ARCHIVED"]);

const articleKey = v.object({ id: v.optional(ArticleIdSchema) });
const articleValue = v.object({
  blogId: BlogIdSchema,
  status: v.optional(ArticleStatusSchema), // 作成時に USE_DEFAULT と書いたときの値はルールで入れる
  authorId: UserIdSchema,
  reviewerId: UserIdSchema,
  slug: v.pipe(v.string(), v.minLength(1)),
  publishAt: v.pipe(v.number(), v.integer()),
  approvedAt: v.optional(v.nullable(v.number())),
});

export const article = model({
  name: "article",
  schema: {
    key: articleKey,
    value: articleValue,
    persisted: v.object({
      ...articleKey.entries,
      ...articleValue.entries,
      status: ArticleStatusSchema,
      approvedAt: v.nullable(v.number()),
      id: v.union([ArticleIdExistedSchema, ArticleIdNewSchema]),
      blogId: BlogIdExistedSchema,
      reviewerId: UserIdExistedSchema,
    }),
    immutableFields: ["blogId", "authorId"], // 作成のあとに変えられない value の項目
  },
});

export type ArticleValue = Value<typeof article>; // schema.key と schema.value の出力型を合わせた型
export type Article = Persisted<typeof article>; // schema.persisted の出力型
export type ExistingArticle = Omit<Article, "id"> & { id: ArticleIdExisted }; // DB から読んだ記事の型
```

- **`schema.key`**: モデルを特定する項目のスキーマです。`id` に加えて、`tenantId` のように既存の値を探すのに必ず要る項目を書きます。key の項目はどの操作でも入力に必要で、`update` と `delete` では key 全体を検証してから `fetch` に渡します。`id` は `create` では採番前で入力にないので、省略可能にしておく必要があります（`update` と `delete` では必須として扱います）。key の項目は `update` で変えられません。
- **`schema.value`**: モデルが持つ項目のスキーマです。required と optional は、完成したモデルの値にその項目が必ずあるかどうかを表します。`create` では value 全体を検証します。`update` では value は差分なので、既存の値を取得する前に、入力に含まれた項目だけを各項目のスキーマで検証します。そのため、トップレベルはオブジェクトスキーマ（Valibot の `v.object`、Zod の `z.object`）である必要があります。オブジェクト全体に付けた検証（Valibot の `v.pipe(v.object(...), v.check(...))` や Zod の `z.object(...).refine(...)` で書く「開始は終了より前」など）は、作成時は入力の value 全体に、更新時は既存の値に差分を重ねた値にかかるので、作成と更新の両方で効きます。
  - key と value に同じ項目は書けません（`model` が型エラーになります）。
  - value スキーマでは値を検証するだけにして、変換することは推奨しません（入力の型と出力の型を同じにします）。value に渡された値は「この値で保存してほしい」という要求なので、ここで書き換えると、保存されるものが要求と違ってしまいます。前後の空白の除去や、JSON で届いた文字列から `Date` への復元のような整形が必要なら、value に渡す前の境界（プレゼン層や usecase 層など）で行ってください。こうしておくと、`.load()` で読んだ値をそのまま `.save()` に渡しても同じスキーマを通ります。
  - それでも value スキーマで変換する場合、更新では既存の値から引き継いだ変換後の値もこのスキーマに通ることに注意してください。`update` を作るモデル（`.load()` の後に `.save()` を書くモデル）では、スキーマが変換後の値もそのまま受け付けないと `.save()` が型エラーになります。型が変わらない変換（`trim` など）は、変換後の値にもう一度かけても同じ値になるものにしてください。
- **`schema.immutableFields`**: 作成のあとに変えられない value の項目の名前を並べます（省略できます）。key の項目と同じく、`update` と `upsert` の更新ではこの項目を入力に書けません。
  - 型付きのコードでは、書くと型エラーになります。その項目を持つ変数を渡したときや、`upsert` で key と一緒に書いたときも同じです。
  - 型のない入力（HTTP の body など）にこの項目があれば、既存の値と同じでも、`load` の前に `input` の失敗になります（`{ message: "field is immutable after creation: authorId", path: ["authorId"] }`）。全項目を送ってくるフォームは、送る前にこの項目を除いてください。
  - 書けるのは value にあって、値で比べられる（`Object.is` で比べられる）項目だけです。key の項目は、もともと `update` で変えられないので書きません。
  - 保存の線路の rule が更新でこの項目を書き換えると、domain のコードの誤りとして `Panic` になります。
  - 「公開したあとは slug を変えられない」のように条件つきで固定するときは、`rule` で書き、失敗の値も利用者が決めます。
- **`schema.persisted`**: 永続化時の型を決めるためのスキーマです。key と value より強い型（存在確認済み Brand 型など）を持たせられます。ライブラリはこのスキーマで実行時の検証を行いません（未確認の入力に Brand が付くのを防ぐため）。保存パイプラインの終端で `next` がこの型になっていることをコンパイル時に検査します。
- **検証の順番**: 各操作で key と value がどこで検証され、`persisted` の型になるまでの流れは [入力が永続化の型になるまで](#入力が永続化の型になるまで) を参照してください。
- **既定値**: key と value の `v.optional` には既定値を書けません（`model` が型エラーになります）。作成時に `USE_DEFAULT` と書いた項目の値は、[`defaultFields`](#組み込みヘルパー-defaultfields--alwaysallow) で入れます。
- **`id` の扱い**: `model` 自身は `id` の取得や採番を行いません。既存レコードの取得は `modelRules(...).load({ requires, fetch })` に書き、新規 ID の採番も他のフィールドと同様にルールで型を昇格させます。

---

## 操作フェーズと状態型 (`onSave` / `onDelete` / `onDecide`)

ルールを定義するときは、第 1 引数に「どの対象・どの操作フェーズのルールか」を表す値を渡します。パイプラインを流れる初期状態の型はフェーズごとに異なります。

| 操作フェーズ     | 指定する値                | 初期状態の型                                                      |
| ---------------- | ------------------------- | ----------------------------------------------------------------- |
| モデルの保存     | `article.onSave`          | `{ pre: Article \| null, next: ArticleValue, input, actor, now }` |
| モデルの削除     | `article.onDelete`        | `{ pre: Article, next: null, input: key, actor, now }`            |
| アクションの判定 | `previewArticle.onDecide` | `{ input, actor, now }`                                           |

- **`pre`**: DB から読み込んだ既存の値（`load` の `fetch` が成功として返した値）。新規作成時は `null` です。ルール定義時点では `load` が未定のため、`pre` の型は `Persisted<M>` になります。`fetch` のより具体的な返り値型（例: `ExistingArticle`）を前提としたい場合は `.assuming<...>()` を付け、パイプラインの先頭に配置します（開始状態がその型を満たすかを `modelRules` が検査します）。
- **`next`**: 変更後の値。更新時は既存値に入力値をマージしたオブジェクトです（型は `ArticleValue` ですが、入力で省略されたフィールドには既存値が引き継がれます）。
- **`input`**（保存・削除）: 呼び出し時に指定した項目だけを持つ、検証済みの入力です。保存では key と指定した value の項目（`Partial<ArticleValue>`）、削除では key です。`next` が既存値と同じでも、その項目を指定したかどうかは `input` で分かります。新規作成時は入力全体です。ルールは `input` を書き換えられません（`check` が `input` を返すと `ruleset.add()` で型エラーになります）。
- **`now`**: 呼び出し開始時の時刻（`clock` プロバイダーが返す数値）。1 回の実行中は固定値です。

### 前段ルールの型昇格を前提にする (`assuming`)

前のステップで型が絞り込まれた状態を前提にするルールは、`.assuming<...>()` で前提型を追加します。

```ts
article.onSave.assuming<{ next: { reviewerId: UserIdExisted } }>();
```

`ruleset.add(...)` の際、前段までのステップでその型を満たしていなければコンパイルエラーになります。

> **なぜ型引数ではなく値 (`article.onSave`) で渡すのか**: TypeScript では型引数の一部だけを明示して残りを推論できないためです。値で渡すことで、状態の型と `requires` の型を両方とも引数から自然に推論できます。

---

## 外部依存を宣言する (`port` / `cached`)

`port` は `check` から呼び出す外部機能（リポジトリ参照や ID 採番など）のインターフェース宣言です。引数・返り値・エラーの型だけを持ち、実装は持ちません。

```ts
import { port, cached } from "domain-rules";

// 既存の記事を取得する（modelRules の load の fetch から呼ぶ）
export const findArticleById = port("findArticleById").of<(id: ArticleId) => ExistingArticle | null, InfraError>();

// 存在確認できれば、存在確認済みの型として同じ ID を返す
export const requireExistingUser = port("requireExistingUser").of<
  (id: UserId) => UserIdExisted,
  "USER_NOT_FOUND" | InfraError
>();

type Blog = { readonly id: BlogIdExisted; readonly acceptsPosts: boolean };

// cached を付けると、1 回の実行内で同じ引数の呼び出し結果をキャッシュする
export const findBlog = cached(port("findBlog").of<(id: BlogId) => Blog | null, InfraError>());

export const findArticlesInBlog = cached(
  port("findArticlesInBlog").of<(blogId: BlogId) => readonly ExistingArticle[], InfraError>(),
);

export const newArticleId = port("newArticleId").of<() => ArticleIdNew, InfraError>();
```

- `port` は特定のモデルやフェーズに紐づかないため、保存・削除・アクションのどのルールからも呼び出せます。
- **オンデマンド取得**: データの取得は `check` が `port` を呼び出したタイミングでのみ行われます。ライブラリが先回りして一括取得することはありません。
- `check` の中では `await findBlog(id)` のように呼び出し、`Result<Blog | null, InfraError>` が返ります。エラーをそのままルールの失敗にするか、別のエラー型に変換するかは `check` 側で制御します。
- **`cached(p)` とキャッシュ方針**: `cached(p)` でラップすると、1 回のメソッド実行中に同じ引数で 2 回目以降呼ばれたとき、実処理を実行せず 1 回目の結果を再利用します。ドメインルールは最新の状態で検証する前提のため、リクエストをまたぐキャッシュは行わず、実行終了とともに破棄されます（異なる引数をまとめるバッチ化や自動並列化は行いません。並列に呼ぶ書き方は [port を並列に呼ぶ](#port-を並列に呼ぶ) 参照）。引数は 1 つずつ値で比べるので（`undefined` と `null` は別、`NaN` どうしは同じ）、`cached` にできるのは引数が文字列・数値・BigInt・真偽値・symbol・`null`・`undefined` だけの port です。object や配列を取る port に付けると型エラーになります。

---

## ルールを定義する (`rule`)

`rule` はパイプラインの 1 ステップを定義します。`id` は失敗の型の `step` に入る判別用の識別子で、`description` は人が読むための説明です。説明の文言を直しても `id` を変えなければ、呼び出し側の分岐はそのまま動きます。`id` はログやエラーコードとして扱いやすい ASCII の名前にしておくことをおすすめします。外部ポートを使う場合は `requires` に指定し、`check` の第 2 引数から受け取ります(第 3 引数の [`safeTry`](#port-の結果を-yield-で取り出す-safetry) でも受け取れます)。

```ts
import { rule, assertUnchanged, NO_CONDITION, always, onCreate, changed, next, pre, and, not } from "domain-rules";
// actor は domainDefinitionKit が返したもの。述語はその actor の型を受け取る
import { Result } from "@praha/byethrow";

export const authorIsNotReviewer = rule(article.onSave, {
  id: "reviewerIsNotAuthor",
  description: "著者とレビュアーは別の人",
  when: always,
  check: (s) => (s.next.authorId !== s.next.reviewerId ? Result.succeed() : Result.fail("SAME_AUTHOR_AND_REVIEWER")),
});

export const uniqueSlugInBlog = rule(article.onSave, {
  id: "uniqueSlug",
  description: "slug はブログ内で一意",
  requires: { findArticlesInBlog },
  when: changed("slug"),
  check: async (s, { findArticlesInBlog }) => {
    const articles = await findArticlesInBlog(s.next.blogId);
    if (Result.isFailure(articles)) return articles;
    return articles.value.some((a) => a.slug === s.next.slug && a.id !== s.pre?.id)
      ? Result.fail("DUPLICATED_SLUG")
      : Result.succeed();
  },
});

// savedWithDefaults は status に既定値が入った状態（後述の「適用条件を書く」を参照）
export const onlyReviewerPublishes = rule(savedWithDefaults, {
  id: "publishByReviewer",
  description: "公開できるのは今のレビュアーだけ",
  when: changed("status", { pre: "DRAFT", next: "PUBLISHED" }),
  check: (s) => (s.actor.id === s.pre?.reviewerId ? Result.succeed() : Result.fail("NOT_REVIEWER")),
});

export const onlyDraftIsDeletable = rule(article.onDelete, {
  id: "deleteOnlyDraft",
  description: "削除できるのは下書きだけ",
  when: not(pre(isDraft)),
  check: () => Result.fail("NOT_DRAFT"),
});
```

### port の結果を `yield*` で取り出す (`safeTry`)

port の `Result` を `if (Result.isFailure(...)) return ...` で毎回取り出す代わりに、`check` の第 3 引数の `safeTry` を使って書くこともできます。どちらの書き方を使ってもかまいません。

```ts
export const uniqueSlugInBlog = rule(article.onSave, {
  id: "uniqueSlug",
  description: "slug はブログ内で一意",
  requires: { findArticlesInBlog },
  when: changed("slug"),
  check: (s, _, { safeTry }) =>
    safeTry(async function* ({ findArticlesInBlog }) {
      const articles = yield* findArticlesInBlog(s.next.blogId);
      return articles.some((a) => a.slug === s.next.slug && a.id !== s.pre?.id)
        ? Result.fail("DUPLICATED_SLUG")
        : Result.succeed();
    }),
});
```

- `safeTry` の関数は `requires` に書いた port を受け取ります。`yield*` に渡すと、成功なら値を返し、失敗ならそこで止まってその失敗が `check` の結果になります。
- 失敗の型は、`yield*` した port の失敗と、最後に返した `Result` の失敗を合わせたものになります。
- 失敗で止まるときは generator を閉じるので、関数の中の `finally` や `using` の後始末は走ります。

### 組み込みヘルパー (`defaultFields` / `alwaysAllow`)

よく使われるパターンのヘルパーが用意されています。作成のあとに変えられない項目は、ヘルパーではなく [`schema.immutableFields`](#モデルを定義する-model) に書きます。

`defaultFields` は、作成時に `USE_DEFAULT` と書いた項目に既定値を入れます。値は固定値か、状態 `s`（`pre` / `next` / `input` / `actor` / `now`）から値を作る関数で書きます。

```ts
import { defaultFields } from "domain-rules";

export const articleDefaults = defaultFields(article.onSave, {
  status: "DRAFT",
  approvedAt: null,
  slug: (s) => `blog_at_${s.now}`,
});
```

- 値を入れるのは、作成時に `next` の項目が `undefined` のとき（`USE_DEFAULT` と書いた項目は `next` に入りません）だけです。`null` を指定した項目は上書きしません。更新では既存の値を引き継ぐので、何もしません。
- 既定値を書けるのは、value で省略できて、`schema.persisted` では必ずある項目だけです。それ以外の項目を書くと型エラーになります。省略できない項目には既定値が使われません。永続化の型でも省略できる項目は、更新後に値がある型にできません。key の項目（`id` など）は、採番のような port を使うルールで入れます。
- 既定値の網羅は強制しません。省略できる項目に誰も値を入れなければ、保存パイプラインの終端の `persisted` の型検査で型エラーになります。
- `when` は `always` です。通ったあとのルールは、指定した項目に値がある型で受け取れます。失敗はしません。
- port は受け取りません。採番のように port が要る値は、`rule` で書きます（[`id` と `actor` の昇格例](#id-と-actor-の昇格例) を参照）。時刻は `s.now` を使います。
- `id` は既定で `"defaultFields"`、`description` は `"defaults for fields omitted on create: status, approvedAt, slug"` です。同じ線路に複数置くときは、第 3 引数の `{ id }` で変えます。

条件なしで削除を許可するモデルには、`.delete(ruleset(alwaysAllow))` を指定できます。`alwaysAllow` の `id` は `"alwaysAllow"` です。

> **ルール定義オブジェクトを変数に切り出すときの注意**:
> `const def = { id: "..." as const, ... }` のようにオブジェクトリテラルを別の変数に置いて `rule()` へ渡す場合は、`id` に `as const` を付けてください。付けないと `id` の型が `string` に広がり、失敗型の `step` がリテラル型で判別できなくなります（`rule()` にインラインで渡す場合は不要です）。

---

## 適用条件を書く (`when`)

`domain-rules` 自体は「状態遷移」という特別機能を持たず、状態判定は通常の述語関数として表現します。

```ts
export const isDraft = (a: ArticleValue) => a.status === "DRAFT";
export const isPublished = (a: ArticleValue) => a.status === "PUBLISHED";
export const isApproved = (a: ArticleValue) => a.approvedAt !== null;
```

`schema.value` で省略可能にした項目の既定値は、[`defaultFields`](#組み込みヘルパー-defaultfields--alwaysallow) で入れます。そのあとのルールは `.assuming<...>()` で、既定値が入った状態を前提にします。

```ts
type Defaulted = { readonly next: { readonly status: ArticleStatus; readonly approvedAt: number | null } };
const savedWithDefaults = article.onSave.assuming<Defaulted>();

export const articleDefaults = defaultFields(article.onSave, { status: "DRAFT", approvedAt: null });

// status を読むルールは savedWithDefaults に書く
export const statusChangesAreAllowed = rule(savedWithDefaults, { ... });
```

### 組み込みの `when` ビルダー

| 用途                                                              | 書き方                                                                                | 利用できるフェーズ   |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------- |
| 常に適用する                                                      | `always`                                                                              | すべて               |
| 新規作成時のみ                                                    | `onCreate`                                                                            | `onSave`             |
| フィールドが変化したとき（新規作成時も含む）                      | `changed("slug")`                                                                     | `onSave`             |
| 指定値から別の値へ変化したとき（新規作成時は除外）                | `changed("status", { pre: "DRAFT", next: NO_CONDITION })`                             | `onSave`             |
| 指定値へ変化したとき（新規作成時にその値で始まる場合も含む）      | `changed("status", { pre: NO_CONDITION, next: "PUBLISHED" })`                         | `onSave`             |
| 指定値から指定値へ変化したとき                                    | `changed("status", { pre: "DRAFT", next: "PUBLISHED" })`                              | `onSave`             |
| 呼び出し時にフィールドを指定したとき（値が同じでも、`null` でも） | `given("serial")`                                                                     | `onSave`, `onDelete` |
| 変更後の値が述語を満たすとき                                      | `next(isPublished)`                                                                   | `onSave`             |
| 既存の値が述語を満たすとき（新規作成時は除外）                    | `pre(isDraft)`                                                                        | `onSave`, `onDelete` |
| 操作者 (`actor`) が述語を満たすとき                               | `actor(isAdmin)`、`actor((a, s: { next: ArticleValue }) => a.id === s.next.authorId)` | すべて               |
| 論理演算での合成                                                  | `and(...)`、`or(...)`、`not(...)`                                                     | すべて               |
| カスタム条件関数                                                  | `(s) => boolean`                                                                      | すべて               |

- 使えないフェーズや存在しないフィールド名を指定すると、コンパイルエラーになります。
- `changed` の条件は、`pre` と `next` の両方を書きます。片方だけを条件にするときは、もう片方を `NO_CONDITION` と書きます。どちらも条件にしないときは、`changed("slug")` のように第 2 引数ごと省きます。
- `onCreate`・`changed`・`given` と、それを `and`・`or`・`not` で組み合わせた条件は、呼び出し方（どの項目を `NO_UPDATE` にしたかなど）から当たらないと分かれば、そのルールの失敗がメソッドの型から外れます（[呼び出し方による失敗の絞り込み](#呼び出し方による失敗の絞り込み) を参照）。値を見る `next`・`pre`・`actor` やカスタム条件関数は、型から外れません。
- `changed` は値の変化を、`given` は「その項目に値を書いた（`NO_UPDATE` などの意思ではなく）」という呼び出し側の意思を見ます。既存値と同じ値を指定したとき、`changed` は偽、`given` は真です。「未設定のときだけ設定できる」のように、同じ値での指定も弾きたいルールには `given` を使います。
- `actor` 述語の第 2 引数（状態 `s`）は型推論できないため、参照する場合は上記のように型注釈を書きます。
- `changed` の変化判定は `Object.is` で行います。そのため指定できるのは、値が文字列・数値・BigInt・真偽値・symbol・`null`・`undefined` の項目だけです。配列や object（`Date` を含む）の項目を指定すると型エラーになります。中身が同じでも別参照なら「変化した」と判定され、誤って当たったり失敗したりするためです。配列の変化を条件にするときは、何を変化とみなすか（順番を区別するか、要素をどう対応づけるかなど）を `pre(述語)` と `next(述語)` や `check` の中で書いてください。複数フィールドにまたがる条件も、`pre(述語)` と `next(述語)` を `and` 等で組み合わせて書きます。
- `when` には `{ kind: "changed", ... }` のようなメタデータが付与され、`plan()` で構造を可視化できます。手書きの関数にも `describe("公開済みの記事", (s) => ...)` で説明を付けられます。

### `actor` 条件は `when` と `check` のどちらに書くか

- **対象者によってルール自体の適用有無が変わる場合** → `when` に書く（例: 「管理者以外は公開後の `slug` を変更不可」では、管理者に対してはルール自体をスキップする）
- **特定のイベント時に権限不足をエラーとして返したい場合** → `check` に書く（例: 「公開操作時に今のレビュアーでなければエラー」）

---

## 確認済みの値で型を昇格させる

`check` が `Result.succeed(patch)` の形でオブジェクトを返すと、その内容が状態にマージされ、以降のステップではより狭い型（交差型）として扱われます。`next` のフィールドや `actor` を絞り込んだり、新しいプロパティを状態に追加したりできます。

- **安全性の制約**: `next` のフィールドや `actor` を更新する場合、置換後の型は元の型の**部分型（より狭い型）**でなければなりません。無関係な型への置き換えや、一度狭めた型と矛盾する型への変更は、`ruleset.add()` 時にコンパイルエラーになります。値の形式変換は入力スキーマ側で行ってください。

```ts
export const reviewerExists = rule(article.onSave, {
  id: "reviewerExists",
  description: "レビュアーが存在する",
  requires: { requireExistingUser },
  when: always,
  check: async ({ pre, next }, { requireExistingUser }) => {
    // 既存の値は確認済みなので、変更されていなければ再取得しない
    if (pre && pre.reviewerId === next.reviewerId) {
      return Result.succeed({ next: { reviewerId: pre.reviewerId } });
    }
    const reviewerId = await requireExistingUser(next.reviewerId);
    if (Result.isFailure(reviewerId)) return reviewerId;
    return Result.succeed({ next: { reviewerId: reviewerId.value } });
  },
});

export const blogExists = rule(article.onSave, {
  id: "blogExists",
  description: "ブログが存在する",
  requires: { findBlog },
  when: always,
  check: async ({ pre, next }, { findBlog }) => {
    if (pre && pre.blogId === next.blogId) {
      return Result.succeed({ next: { blogId: pre.blogId } });
    }
    const blog = await findBlog(next.blogId);
    if (Result.isFailure(blog)) return blog;
    return blog.value ? Result.succeed({ next: { blogId: blog.value.id } }) : Result.fail("BLOG_NOT_FOUND");
  },
});

// 前段の blogExists で blogId が BlogIdExisted に昇格していることを前提にする
export const blogAcceptsPosts = rule(article.onSave.assuming<Defaulted & { next: { blogId: BlogIdExisted } }>(), {
  id: "blogAcceptsPosts",
  description: "投稿を受け付けているブログ",
  requires: { findBlog: assertUnchanged(findBlog) },
  when: changed("status", { pre: NO_CONDITION, next: "PUBLISHED" }),
  check: async ({ next }, { findBlog }) => {
    const blog = await findBlog(next.blogId);
    if (Result.isFailure(blog)) return blog;
    return blog.value?.acceptsPosts ? Result.succeed() : Result.fail("BLOG_CLOSED");
  },
});
```

> **注意 (`always` 以外の `when` による昇格)**:
> `when` が `always` でない場合、条件に一致せずスキップされる可能性があるため、そのルールを通過した後の型は「昇格した型 | 昇格前の型」のユニオン型になります。`next.id` のように最終的に必ず確定させたいフィールドは、`when: always` のルール内の分岐で確定させるのが定石です。

### `id` と `actor` の昇格例

```ts
// 既存記事なら既存の id を引き継ぐ
export const existingArticleId = rule(article.onSave, {
  id: "keepExistingId",
  description: "既存の記事の id",
  when: always,
  check: ({ pre }) => Result.succeed({ next: { id: pre?.id } }),
});

// 未確定（新規作成）なら採番ポートから id を発行する
export const articleIdAssigned = rule(article.onSave.assuming<{ next: { id: Article["id"] | undefined } }>(), {
  id: "assignNewId",
  description: "新しい記事に id を付ける",
  requires: { newArticleId },
  when: always,
  check: async ({ next }, { newArticleId }) => {
    if (next.id !== undefined) return Result.succeed({ next: { id: next.id } });
    const id = await newArticleId();
    if (Result.isFailure(id)) return id;
    return Result.succeed({ next: { id: id.value } });
  },
});

// actor の昇格（型述語で絞り込む）
export const isMember = (actor: AppActor): actor is MemberActor => actor.role === "MEMBER" || actor.role === "ADMIN";

const memberOnly = {
  id: "memberOnly" as const,
  description: "記事を変更できるのはメンバーだけ",
  when: always,
  check: ({ actor }: { actor: AppActor }) => (isMember(actor) ? Result.succeed({ actor }) : Result.fail("NOT_MEMBER")),
};

export const memberCanSave = rule(article.onSave, memberOnly);
export const memberCanDelete = rule(article.onDelete, memberOnly);
```

---

## モデルのルール定義を組み立てる (`modelRules`)

モデルごとに 1 つの `modelRules` を定義します。保存と削除のパイプラインは `ruleset(firstRule).add(nextRule)...` で構築します。`add` は元の `ruleset` を変更せず新しいインスタンスを返します。

```ts
import { modelRules, ruleset } from "domain-rules";

export const articleRules = modelRules(article)
  .load({
    requires: { findArticleById },
    fetch: async ({ input }, { findArticleById }) => {
      const found = await findArticleById(input.id);
      if (Result.isFailure(found)) return found;
      return found.value ? Result.succeed(found.value) : Result.fail("ARTICLE_NOT_FOUND");
    },
  })
  .save(
    ruleset(memberCanSave)
      .add(articleDefaults)
      .add(statusChangesAreAllowed)
      .add(blogExists)
      .add(reviewerExists)
      .add(authorIsNotReviewer)
      .add(uniqueSlugInBlog)
      .add(publishAtInFuture)
      .add(onlyReviewerPublishes)
      .add(onlyAuthorChangesReviewer)
      .add(slugLockedAfterPublish)
      .add(publishedIsApproved)
      .add(blogAcceptsPosts)
      .add(existingArticleId)
      .add(articleIdAssigned),
  )
  .delete(ruleset(memberCanDelete).add(onlyDraftIsDeletable));
```

- **`.load({ requires, fetch })`**: 既存の値を取得するステップを定義します。`update` / `upsert` / `delete` メソッドを生成するために必要で、`save` / `delete` より前に呼び出します。`fetch` はルールの `check` と同じく `requires` に書いたポートを受け取り、`Result` を返します。第 1 引数は `{ input, actor }` で、`input` は `schema.key` で検証した key（`id` は必ず入り、`tenantId` など key に書いた項目も必須の型で入ります）、`actor` はメソッドに渡された操作者です。`actor` の値も取得条件に使えます。成功の値は `schema.persisted` と、key と value を合わせた出力型の両方に代入可能である必要があり、そのまま `pre` になります。ライブラリは成功の値も失敗の値も解釈しません。見つからなかったときの失敗は、`fetch` が自分で返します。
- **`.save(ruleset)`**: `create` を生成します（`.load()` の後に書くと `update` と `upsert` も生成されます）。保存パイプラインの終端で `next` が `schema.persisted` の型を満たしていないとコンパイルエラーになります。
- **`.delete(ruleset)`**: `.load()` の後にだけ指定でき、`delete` を生成します。指定しなければ削除メソッドは生えません。

### `actor` 型

`actor` の型は [`domainDefinitionKit`](#ドメインを定義する道具を受け取る-domaindefinitionkit) で決めます。`model` がその `actor` の型を持つので、`modelRules` が作るメソッドの引数と各 rule の状態の `actor` は、何も書かなくてもその型になります。

---

## 永続化を伴わない操作を定義する (`action` / `actionRules`)

プレビュー閲覧やダウンロード可否判定など、DB への保存を伴わない操作は `action` として定義します。`action` の入力スキーマには Zod または Valibot のスキーマが使えます。

```ts
import { actionRules, cached, port, rule, ruleset, always } from "domain-rules";
// action は domainDefinitionKit が返したもの

export const previewArticle = action({
  name: "previewArticle",
  input: v.object({ blogId: BlogIdSchema, articleId: ArticleIdSchema }),
});

export const findArticle = cached(
  port("findArticle").of<(blogId: BlogId, id: ArticleId) => ExistingArticle | null, InfraError>(),
);

export const targetArticleExists = rule(previewArticle.onDecide, {
  id: "articleExists",
  description: "対象の記事が存在する",
  requires: { findArticle },
  when: always,
  check: async ({ input }, { findArticle }) => {
    const article = await findArticle(input.blogId, input.articleId);
    if (Result.isFailure(article)) return article;
    return article.value ? Result.succeed({ article: article.value }) : Result.fail("ARTICLE_NOT_FOUND");
  },
});

export const notArchived = rule(previewArticle.onDecide.assuming<{ article: ExistingArticle }>(), {
  id: "noPreviewWhenArchived",
  description: "アーカイブ済みの記事はプレビューできない",
  when: always,
  check: ({ article }) => (article.status !== "ARCHIVED" ? Result.succeed() : Result.fail("ARCHIVED")),
});

export const canPreview = rule(previewArticle.onDecide.assuming<{ article: ExistingArticle }>(), {
  id: "previewByAuthorOrReviewer",
  description: "プレビューできるのはメンバーの著者かレビュアーだけ",
  when: always,
  check: ({ actor, article }) => {
    if (!isMember(actor)) return Result.fail("NOT_ALLOWED");
    if (actor.id === article.authorId) return Result.succeed({ viewerRole: "author" as const });
    if (actor.id === article.reviewerId) return Result.succeed({ viewerRole: "reviewer" as const });
    return Result.fail("NOT_ALLOWED");
  },
});

export const previewArticleRules = actionRules(previewArticle, {
  rules: ruleset(targetArticleExists).add(notArchived).add(canPreview),
  output: ({ article, viewerRole }) => ({ article, viewerRole }),
});
```

`output` には最後の状態を受け取って結果を組み立てる関数を渡します（返り値不要なら `output: () => undefined`）。

---

## 条件に応じてイベントを発行する (`emit`)

「記事が公開されたらレビュアーに知らせる」のように、条件に応じて何かが起きたことを外へ伝えたいときは、`emit` でイベントを発行するステップを定義します。条件は `rule` と同じく `when` で書き、イベントの中身は `event` が返す値です。

```ts
import { emit, changed } from "domain-rules";

// id を確定するルールと、レビュアーの存在を確かめるルールのあとに置く前提で、昇格した型を assuming で受け取る
export const articlePublished = emit(
  savedWithDefaults.assuming<{ next: { id: Article["id"]; reviewerId: UserIdExisted } }>(),
  {
    id: "articlePublished",
    description: "公開されたらレビュアーに知らせる",
    when: changed("status", { pre: "DRAFT", next: "PUBLISHED" }),
    event: (s) =>
      ({
        type: "ARTICLE_PUBLISHED",
        articleId: s.next.id,
        reviewerId: s.next.reviewerId,
        publishedBy: s.actor.id,
      }) as const,
  },
);

export const articleRules = modelRules(article)
  .load({ ... })
  .save(ruleset(memberCanSave).add(articleDefaults) /* ... */ .add(articleIdAssigned).add(articlePublished));
```

- `emit` は `ruleset` に `rule` と並べて置けます。保存・削除・アクションのどの線路にも置けます。
- `event` が受け取る状態の型は、`rule` の `check` と同じく渡した線路の型です。前段のルールで昇格した型を使うときは、[`assuming`](#前段ルールの型昇格を前提にする-assuming) で前提にし、そのルールより後ろに置きます。前提にした昇格が起きない位置に置くと、`add` で型エラーになります。
- イベントの型をリテラルのまま残したいときは、`event` の戻り値に `as const` を付けます。
- `event` は同期の純関数で、port を受け取りません。通知先を決めるのに外部の値が要るとき（「その場所を担当する管理者」など）は、前段の `rule` で取得して状態に入れておきます。宛先のメールアドレスや表示名、リンクの URL など配送に要る値は、イベントには ID だけを入れ、配送する側で引いてください。
- 1 つの `emit` が発行するイベントは 1 つです。複数のイベントを発行したいときは `emit` を並べます。
- `when` が `false` ならイベントは発行されず、状態をそのまま次へ渡します。`emit` は状態を変えず、失敗もしません。
- `id` と `description` は [`plan`](#ルール構成を確認する-plan) で構成を確かめるためのもので、イベントには含まれません。

発行されたイベントは、メソッドの成功の値の `events` に、パイプライン上の順に並びます。後段のルールで失敗したときは、それより前の `emit` が発行したイベントも返りません。

以下の `db.transactionResult` はアプリ側で用意する関数です。コールバックが `Success` を返した場合だけコミットし、`Failure` の場合はロールバックしてその失敗を返します。コールバックが例外を投げた場合もロールバックします。コミット中の通信断などで結果が不明な場合は、ロールバック済みの `Failure` と区別します。正常終了でコミットする DB API では、アダプター内で `Failure` をロールバック用の例外に変換し、トランザクションの外で元の `Failure` に戻します。

```ts
const publishArticle = async (id: ArticleId, actor: AppActor) => {
  const r = await domain.article.update({ input: { ...articleUnchanged, id, status: "PUBLISHED" }, actor });
  if (Result.isFailure(r)) return r;
  const { persistable, events } = r.value;
  return db.transactionResult(async (tx) => {
    const saved = await articleRepository.save(tx, persistable);
    if (Result.isFailure(saved)) return saved;
    return outbox.push(tx, events);
  });
};
```

`save` と `outbox.push` はどちらも `Result` を返します。保存が競合したらイベントは記録せず、outbox への書き込みが失敗したら記事の保存も取り消します。

- `events` の要素は `event` が返した値そのものです。ライブラリは何も付け足しません。区別が要るなら `type` などをイベントに持たせ、ハンドラに要る `actor` や時刻も `event` の中で状態から入れてください。
- `events` は封の外にある読み取り専用のデータなので、`open()` せずに読めます。

### イベントの型を取り出す (`DomainEvent`)

配送する側のハンドラや outbox の型は、`DomainEvent` で定義から取り出せます。イベントの型を別に書き起こさないので、`event` の戻り値を変えればハンドラの型も追従します。

```ts
import type { DomainEvent } from "domain-rules";

type ArticlePublished = DomainEvent<typeof articlePublished>;
// { readonly type: "ARTICLE_PUBLISHED"; readonly articleId: ...; readonly reviewerId: ... }

type ArticleEvent = DomainEvent<typeof articleRules>;
// articleRules の保存と削除の線路に置いた emit が発行しうるイベントの和

const handle = (e: ArticleEvent) => {
  switch (e.type) {
    case "ARTICLE_PUBLISHED":
      return notifyReviewer(e.reviewerId, e.articleId);
  }
};
```

| 渡すもの                     | 得られる型                                              |
| ---------------------------- | ------------------------------------------------------- |
| `emit` の戻り値              | その `emit` の `event` が返す型                         |
| `ruleset`                    | その `ruleset` に並べた `emit` のイベントの和           |
| `modelRules` / `actionRules` | 保存・削除・判定の線路に置いた `emit` のイベントの和    |
| `bind` の戻り値 (`domain`)   | `bind` に渡したすべてのモデルとアクションのイベントの和 |

`emit` を 1 つも置いていなければ `never` です。ドメイン全体のイベントを 1 つの outbox やディスパッチャで受けるときは、`bind` の戻り値から取ります。

```ts
export const domain = bind([articleRules, previewArticleRules], { providers });

type AppEvent = DomainEvent<typeof domain>;
// = DomainEvent<typeof articleRules> | DomainEvent<typeof previewArticleRules>
```

`domain` の各メソッドが返す `events` の型から引くので、`bind` に渡すルール定義を足せば `AppEvent` にも加わります。

イベントの配送、保存とイベントの記録の整合（outbox）、冪等キー・相関 ID・配送順の保証、まとめて送る処理は、ライブラリに仕組みがないので、アプリケーション側で書きます。ライブラリはハンドラを呼びません。書き方は [イベントを配送する](#イベントを配送する) を参照してください。

---

## 実装を注入する (`provide` / `bind`) とテスト

`provide` で各 `port`（および `clock`）に実装を与え、`bind` でルール定義と結合して実行用オブジェクトを生成します。

```ts
import { provide, bind, clock } from "domain-rules";

export const providers = [
  provide(findArticleById, (id) => articleRepository.findById(id)),
  provide(newArticleId, () => createArticleId()),
  provide(requireExistingUser, (id) => userRepository.requireExisting(id)),
  provide(findBlog, (id) => blogRepository.findById(id)),
  provide(findArticlesInBlog, (blogId) => articleRepository.findByBlog(blogId)),
  provide(findArticle, (blogId, id) => articleRepository.find(blogId, id)),
  provide(clock, () => Date.now()),
] as const;

export const domain = bind([articleRules, previewArticleRules], { providers });
// {
//   article: { create, update, upsert, delete },
//   previewArticle: { decide },
// }
```

- `providers` を変数に置く場合は、ポート名が `string` に広がるのを防ぐため `as const` を付けてください（配列リテラルを直接 `bind` に渡す場合は不要です）。
- **型チェックと起動時チェック**: 必要なプロバイダーの不足はコンパイル時に型エラーになります。また、実行時にも `bind` 内で重複するモデル／アクション名やプロバイダーの不足・重複を検査します（`cached(p)` は元の `p` と同じポートとして照合されます）。

### テストでの利用

テストでは `provide.value` で固定値を渡すだけで済むため、リポジトリのモックフレームワークは不要です。

```ts
const testDomain = bind([articleRules], {
  providers: [
    provide.value(findArticleById, existingArticle),
    provide.value(newArticleId, ArticleIdNewSchema.parse("art_1")),
    provide.value(requireExistingUser, UserIdExistedSchema.parse("usr_1")),
    provide.value(findBlog, openBlog),
    provide.value(findArticlesInBlog, []),
    provide.value(clock, 1_700_000_000_000),
  ],
});
```

---

## 実行時の挙動と失敗の型 (`create` / `update` / `delete` / `decide`)

ユースケース層では `bind` が生成したメソッドを呼び出すだけです。

```ts
const saved = await Result.pipe(
  domain.article.update({ input: { ...articleUnchanged, id: articleId, status: "PUBLISHED" }, actor }),
  Result.andThen(({ persistable }) => repository.save(persistable)),
);
```

### メソッド一覧と返り値

| メソッド | 引数                                                  | 成功時の返り値                                                  |
| -------- | ----------------------------------------------------- | --------------------------------------------------------------- |
| `create` | `{ input, actor }`（key（`id` を除く）と value 全体） | `{ persistable: Persistable<M, "create">, events }`             |
| `update` | `{ input, actor }`（key（`id` 必須）と value の差分） | `{ persistable: Persistable<M, "update">, events }`             |
| `upsert` | `{ input, actor }`（`create` か `update` の入力）     | `{ persistable: Persistable<M, "create" \| "update">, events }` |
| `delete` | `{ input, actor }`（key（`id` 必須）だけ）            | `{ deletable: Deletable<M>, events }`                           |
| `decide` | `{ input, actor }`                                    | `{ decision: Decision<A, T>, events }`                          |

`events` は線路に置いた [`emit`](#条件に応じてイベントを発行する-emit) が発行したイベントの列で、型は発行しうるイベントの和の `readonly` 配列です。`emit` を置いていなければ空の配列です。

`upsert` は `input.id` が `CREATE_NEW` なら新規作成、id なら `load` の `fetch` で既存値を取得して更新します。`fetch` が失敗を返せば `load` で失敗します。

### 入力の書き方 (`NO_UPDATE` / `USE_DEFAULT` / `CREATE_NEW`)

入力には、モデルのすべての項目を書きます（`update` では [`schema.immutableFields`](#モデルを定義する-model) の項目を除きます）。値を書かない項目には、`undefined` を渡したり項目を省いたりせず、意思の名前を書きます。名前の値は symbol なので、`undefined` や省略は型エラーになります。

| 名前          | 書く場所                  | 意味                                                                                         |
| ------------- | ------------------------- | -------------------------------------------------------------------------------------------- |
| `NO_UPDATE`   | `update` の value の項目  | 既存の値を変えない                                                                           |
| `USE_DEFAULT` | `create` の省略できる項目 | 値は既定に任せる（[`defaultFields`](#組み込みヘルパー-defaultfields--alwaysallow) で入れる） |
| `CREATE_NEW`  | `upsert` の `id`          | 新しく作る                                                                                   |

```ts
import { CREATE_NEW, NO_UPDATE, USE_DEFAULT } from "domain-rules";

// 更新で変えない項目。変える項目だけを後ろで上書きする
// blogId と authorId は schema.immutableFields なので、update には書かない
export const articleUnchanged = {
  status: NO_UPDATE,
  reviewerId: NO_UPDATE,
  slug: NO_UPDATE,
  publishAt: NO_UPDATE,
  approvedAt: NO_UPDATE,
} as const;

const newArticle = {
  blogId,
  authorId,
  reviewerId,
  slug,
  publishAt,
  status: USE_DEFAULT,
  approvedAt: USE_DEFAULT,
} as const;

await domain.article.create({ input: newArticle, actor });
await domain.article.update({ input: { ...articleUnchanged, id, status: "PUBLISHED" }, actor });
await domain.article.upsert({ input: { ...newArticle, id: CREATE_NEW }, actor });
```

すべての項目が入力の型に現れるので、どの項目に値を書いたかが型から分かります。メソッドはこれを使って、[呼び出し方で当たらないルールの失敗を型から外します](#呼び出し方による失敗の絞り込み)。`articleUnchanged` のような値は `as const` を付けて作ってください。付けないと名前の型が `symbol` に広がり、型エラーになります。

### 実行ステップ

メソッドが呼ばれると、以下のステップを上から順に実行します。すべて `Result` を返し、失敗した時点で処理を中断します。

| 順  | ステップ          | 内容                                                                                                       | 失敗時の `error`                       |
| --- | ----------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 1   | `input`           | 入力値をスキーマで検証・変換する                                                                           | `{ issues: StandardSchemaV1.Issue[] }` |
| 2   | `load`            | `modelRules(...).load({ requires, fetch })` で既存データを取得する                                         | `fetch` が返した失敗の値               |
| 3   | `merge`           | 既存データに検証済み入力をマージして `next` を作り、スキーマ全体で検証する                                 | `{ issues: StandardSchemaV1.Issue[] }` |
| 4   | `rule`            | `ruleset` に並べたルールを順に評価・実行する。`emit` はイベントを溜める                                    | 失敗したルールの `check` が返した値    |
| 5   | `seal` / `output` | 保存・削除は検証済みラッパーを生成。アクションは `output` で結果を組み立てる。溜めたイベントと組にして返す | なし                                   |

- **`create`**: `load` をスキップします（`pre` は `null`）。`input` では key と value をそれぞれのスキーマ全体で検証し、両方の問題をまとめて返します。`id` やスキーマにない未知のキーがあると失敗します。
- **`update`**: 全 5 ステップを実行します。`input` では key をスキーマ全体で、value の差分を入力に含まれた項目だけ各項目のスキーマで検証します（未知のキーや、`schema.immutableFields` の項目があれば失敗します）。不正な入力は、ここで `load` の前に失敗します。`load` の `fetch` には key だけを渡します。`merge` の後に、重ねた値を value のスキーマ全体で検証し、項目をまたぐ検証に違反していれば `input` の失敗を返します。
- **`upsert`**: `input.id` が `CREATE_NEW` なら `create`、id なら `update` と同じステップを実行します。
- **`delete`**: `merge` をスキップします（`next` は `null`）。`input` では key をスキーマ全体で検証します。value の項目や未知のキーがあれば失敗します。
- **`decide`**: `load` と `merge` をスキップします。`input` ではアクションの入力スキーマ全体で検証します。

### 入力が永続化の型になるまで

`schema.value` に書いた required と項目をまたぐ検証（refine）は、呼び出しの入力ではなく、**完全な値**にかかります。完全な値は、create では入力の key と value そのもの、update では既存の値 `pre` に差分を重ねたものです。key は fetch で既存の値を探すのに使うので、どの操作でも全体を検証します。青い枠が schema による検証です。

```mermaid
flowchart LR
  K(["入力の key<br/>id・tenantId など"]) --> KC["schema.key<br/>全体を検証"]
  V(["入力の value<br/>create: 全体<br/>update: 差分"]) --> VC["schema.value<br/>渡された項目を検証"]
  KC -->|"update"| F["fetch(key)"] --> PRE(["pre<br/>既存の値"])
  KC -->|"create"| M
  PRE --> M["完全な値にする<br/>create: key ＋ value<br/>update: pre ＋ 差分"]
  VC --> M
  M --> WC["schema.value<br/>完全な値の全体を検証<br/>required・refine"]
  WC --> N(["next<br/>Value 型"]) --> R1

  subgraph RS["onSave の ruleset"]
    R1["rule"] --> R2["rule"] --> R3["…"]
  end

  R3 --> P(["next<br/>Persisted 型"])

  classDef schema fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
  class KC,VC,WC schema
```

- create は DB を引かないので、`fetch` を通りません。value は入力の時点で完全な値なので、図の 2 つの `schema.value` の検証は 1 回の全体の検証にまとまります。
- update の差分は、DB を引く前に項目ごとに検証します。required と refine が効くのは、`pre` に重ねたあとの全体の検証です。
- delete は key だけを受け取り、`schema.key` の検証と `fetch` を通って、`pre` を `onDelete` のルールに渡します。value の項目を渡すと失敗します。
- ruleset は、並べた rule を順に 1 つずつ評価し、そのたびに `next` を昇格させます。最後の rule を通ったあとの `next` が `Persisted` 型になっていなければ、`.save()` が型エラーになります。
- どの段階も `Result` を返し、失敗した時点で止まります。失敗の値は [失敗の型](#失敗の型-failure) を参照してください。

値の型は次のように変わります。

| 段階                                  | 型                                                                    | 決めるもの                                               |
| ------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------- |
| 呼び出しの入力                        | key と value の schema の入力型（操作ごとに上の形）                   | `schema.key` / `schema.value`                            |
| 検証のあと（ルールが受け取る `next`） | `Value<M>`（key と value の出力型を合わせた型）                       | `schema.key` / `schema.value`                            |
| ルールを通ったあと                    | ルールが `check` で返した昇格後の型                                   | 各ルール                                                 |
| 封をした値の `next`                   | `Persisted<M>`。最後の `next` がこの型でなければ `.save()` が型エラー | `schema.persisted`（型の検査だけ。実行時には検証しない） |

### マージ (`merge`) とルール評価の仕様

- **`merge`（`update` 時）**: 入力で `NO_UPDATE` と書いたフィールドは既存値 `pre` をそのまま引き継ぎ（永続化型を維持）、`null` のフィールドは `null` で上書きします。重ねた `next` はスキーマ全体で検証しますが、検証の出力で値を置き換えることはしないので、`pre` から引き継いだ値は永続化型のまま残ります。マージ対象はトップレベルのフィールド（1 段目）のみで、object や配列の項目は入力の値で丸ごと置き換えます。ライブラリはネストした値の中身を見ません。部分的に更新したい値は、モデルの項目をフラットに分けて定義してください。
- **`rule` の評価**: 各ルールは直前の状態を受け取り、まず同期関数 `when` を評価します。`false` なら `check` をスキップして状態をそのまま次へ渡し、`true` なら `check` を実行します。`Result.succeed(patch)` なら `patch` を状態にマージ（`next` はフィールド単位でマージ）して次へ進み、`Result.fail(err)` ならそこで停止します。

### 失敗の型 (`Failure`)

失敗時は、どのステップで失敗したかを表す `step` と固有の `error` を持つ判別可能なユニオン型が返ります。ルールで失敗したときの `step` はそのルールの `id` で、`description` は含みません。

```ts
type Failure =
  | { step: "input"; error: { issues: StandardSchemaV1.Issue[] } }
  | { step: "load"; error: "ARTICLE_NOT_FOUND" | InfraError }
  | { step: "reviewerIsNotAuthor"; error: "SAME_AUTHOR_AND_REVIEWER" }
  | { step: "reviewerExists"; error: "USER_NOT_FOUND" | InfraError }
  | ...;
```

- ライブラリが失敗の分類（NotFound / Conflict / Infra など）を強制することはなく、ルール固有のエラー表現は自由に定義できます。
- ルール内で呼んだ `port` が失敗を返した場合でも、`check` がその失敗を返したときにのみルールの失敗になります（`check` 内でリカバリーや別の失敗値への変換が可能です）。

### 呼び出し方による失敗の絞り込み

1 つのルールセットを作成・編集・公開などのすべての呼び出しが通りますが、`create`・`update`・`upsert` の失敗の型には、その呼び出し方で当たりうるルールの失敗だけが入ります。たとえば status だけを変える公開では、`changed("slug")` や `changed("publishAt")` を条件にしたルールは当たらないので、その `step` は型に入りません。

```ts
const r = await domain.article.update({ input: { ...articleUnchanged, id, status: "PUBLISHED" }, actor });
if (Result.isFailure(r)) {
  r.error.step; // "uniqueSlug" は入らない。"publishByReviewer" などは残る
}
```

当たらないと判定するのは、呼び出し方だけで決まる条件です。

| `when`                         | 当たらないと判定するとき                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `onCreate`                     | `update`                                                                                    |
| `given("f")`                   | `update` で `f` を `NO_UPDATE` と書いた。`create` で `f` を `USE_DEFAULT` と書いた          |
| `changed("f")`                 | `update` で `f` を `NO_UPDATE` と書き、前のルールも `next.f` を書かない                     |
| `changed("f", { pre: 値, … })` | 上に加えて、`create`                                                                        |
| `and`・`or`・`not`             | 組み合わせた条件から決まるとき（`and` はどれかが当たらない、`or` はどれも当たらない、など） |

- 値を見る `next(...)`・`pre(...)`・`actor(...)`、カスタム条件関数、`always` のルールは、型から外れません。
- 値と `NO_UPDATE` のどちらもありうる型（`number | NO_UPDATE` など）の項目は、値を書いたかもしれないものとして扱い、型から外しません。
- `changed` は、前のルールが `next` に書く項目を、値を書いていなくても変わりうるものとして扱います。`blogExists` のように port の結果で値を昇格させるルールは `next.blogId` を書くので、その後ろにある `changed("blogId")` のルールは型に残ります。昇格した値は port の結果で決まり、呼び出し方からは分からないためです。
- 型から外したルールが実行時に失敗した場合は、ライブラリの不具合として `Panic` を投げます。型にない失敗が値として返ることはありません。

---

## 検証済みの値を取り出す (`open`)

`Persistable` / `Deletable` / `Decision` は、パイプラインを通過したことを証明する不透明（opaque）なオブジェクトです。メソッドの成功の値の `persistable` / `deletable` / `decision` に入っており、中身は `open()` で取り出せます。同時に [関連レコードの保存条件](#関連レコードの値を確認する) を `assertions` として取り出せます。並んで返る `events` は封をしていないデータで、`open()` は要りません。

```ts
import { open } from "domain-rules";

const save = (p: Persistable<typeof article, "create" | "update">) => {
  const { pre, next, actor, assertions } = open(p);
  // pre: Readonly<Article> | null（create なら null、update なら既存値）
  // next: Readonly<Article>（永続化スキーマの型）
};
```

| 型                                 | `open()` で取り出せるプロパティ                     |
| ---------------------------------- | --------------------------------------------------- |
| `Persistable<M, "create", Pre, A>` | `pre: null`, `next`, `actor`, `assertions`          |
| `Persistable<M, "update", Pre, A>` | `pre: Readonly<Pre>`, `next`, `actor`, `assertions` |
| `Deletable<M, Pre, A>`             | `pre: Readonly<Pre>`, `actor`, `assertions`         |
| `Decision<Ac, T, A>`               | `value: T`, `actor`, `assertions`                   |

- `Pre` と `A` の型引数は省略可能で、省略時はそれぞれ `Persisted<M>` と、model / action を作った `domainDefinitionKit` で決めた `actor` の型になります。
- `open()` が返すオブジェクトおよび `pre` / `next` は浅く凍結（`Object.freeze`）されており、型上も `Readonly` です。
- 返り値をスプレッド構文などで複製した偽造オブジェクトを `open()` に渡すと、型エラーかつ実行時エラー（`Panic`）になります。

---

## ルール構成を確認する (`plan`)

`plan()` を使うと、実行せずにルールパイプラインの構成（ルールの `id` と `description`・`when` の説明・利用するポート名）を取得できます。

```ts
import { plan } from "domain-rules";

plan(articleRules);
// {
//   load: { ports: ["findArticleById"] },
//   save: [{ id: "memberOnly", description: "記事を変更できるのはメンバーだけ", when: { kind: "always" }, ports: [] }, ...],
//   delete: [...]
// }
```

`emit` も、置いた位置に `id`・`description`・`when` を持つ要素として並びます（port を受け取らないので `ports` は常に空です）。

---

## ライブラリの外で組み合わせて実現する

ここに挙げることは、ライブラリに専用の仕組みがありません。できないという意味ではなく、ライブラリが強制したり簡単にしたりしないので、ライブラリの部品とアプリケーションのコードを組み合わせて利用者が書く、という意味です。なぜ組み込まないかは [設計思想](design.md#ライブラリに組み込まない仕組み) を参照してください。

以下のサンプルは、このガイドのブログ記事ドメインと、それを `bind` した `domain` を使います。`db` や `tx` はアプリケーションの DB クライアントです。

### 永続化する

メソッドは検証済みの値を返すだけで、保存はしません。リポジトリが `Persistable` / `Deletable` を受け取り、`open()` で中身を取り出して保存します。`pre` が `null` なら作成、そうでなければ更新です。

```ts
export const articleRepository = {
  save: async (tx: Tx, p: Persistable<typeof article, "create" | "update">) => {
    const { pre, next, assertions } = open(p);
    if (pre === null) return tx.article.insert(next, assertions);
    return tx.article.update(next.id, next, assertions);
  },
  delete: async (tx: Tx, d: Deletable<typeof article>) => {
    const { pre, assertions } = open(d);
    return tx.article.delete(pre.id, assertions);
  },
};
```

### 変更履歴を残す

ライブラリは変更履歴を記録しません。保存はどのユースケースからでもリポジトリの `save` を通るので、`save` の中で本体と同じトランザクションに履歴を書けば、変更を漏れなく記録できます。「誰が何をどう変えたか」は `open()` で取り出せる `pre` / `next` / `actor` で分かります。操作の意図や接続元の IP などはライブラリが知らないので、ユースケース層でリポジトリに渡します。ここではアプリ側の `tx.article.save` が [関連レコードの値](#関連レコードの値を確認する) を書き込み条件に含め、結果を `Result` で返します。

```ts
type ChangeContext = { readonly intent: string; readonly ip: string; readonly at: number };

export const articleRepository = {
  save: async (tx: Tx, p: Persistable<typeof article, "create" | "update">, ctx: ChangeContext) => {
    const { pre, next, actor, assertions } = open(p);
    const saved = await tx.article.save({ pre, next, assertions });
    if (Result.isFailure(saved)) return saved;
    await tx.articleHistory.insert({ articleId: next.id, actorId: actor.id, before: pre, after: next, ...ctx });
    return Result.succeed();
  },
};

export const publishArticle = async (id: ArticleId, actor: AppActor, req: { readonly ip: string }) => {
  const r = await domain.article.update({ input: { ...articleUnchanged, id, status: "PUBLISHED" }, actor });
  if (Result.isFailure(r)) return r;
  return db.transactionResult((tx) =>
    articleRepository.save(tx, r.value.persistable, { intent: "PUBLISH", ip: req.ip, at: Date.now() }),
  );
};
```

- `ChangeContext` を `save` の必須の引数にすると、意図や IP を渡し忘れた呼び出しが型エラーになります。履歴を書かずに保存する道がなくなります。
- 同じ `update` でも「公開」と「下書きに戻す」のように意図を分けたいときは、[API ごとに受け付ける項目を絞る](#api-ごとに受け付ける項目を絞る) のようにユースケースの関数を分け、それぞれが自分の `intent` を渡します。
- `emit` のイベントは、`when` に合ったときだけ発行されます。そのため、イベントだけでは記録されない変更が出ます。すべての変更を残すには、ここでのようにリポジトリで書きます。

### 並行実行でも一意性などを守る（TOCTOU）

`uniqueSlugInBlog` のようなルールは検証の時点の DB を見るので、検証から保存までの間に別のリクエストが同じ slug を保存すると、両方とも通ります。ルールは分かりやすい失敗を早く返すために残し、最後の守りは DB のユニーク制約に任せます。制約違反は、リポジトリでルールと同じ失敗の値に変えて返すと、呼び出し側の分岐を 1 つにできます。

```ts
export const articleRepository = {
  save: async (tx: Tx, p: Persistable<typeof article, "create" | "update">) => {
    const { pre, next, assertions } = open(p);
    if (assertions.length > 0) return Result.fail("UNSUPPORTED_ASSERTION");
    try {
      if (pre === null) await tx.article.insert(next);
      else await tx.article.update(next.id, next);
      return Result.succeed();
    } catch (e) {
      // ルールを通ったあとに、別のリクエストが同じ slug で保存していた
      if (isUniqueViolation(e, "article_blog_id_slug_key")) return Result.fail("DUPLICATED_SLUG" as const);
      throw e;
    }
  },
};
```

同じレコードへの更新が重なって、あとから保存した側が先の変更を消してしまう（lost update）のを防ぐには、簡易なロックとして version 列を使う楽観ロックが使えます。`schema.persisted` に `version` を足し、保存のたびに 1 つ進めるルールを置きます。`version` は呼び出し側に渡させないので、key と value には書きません。

```ts
export const article = model({
  name: "article",
  schema: {
    key: articleKey,
    value: articleValue,
    persisted: v.object({
      // ...これまでの項目
      version: v.pipe(v.number(), v.integer()),
    }),
  },
});

export const articleVersion = rule(article.onSave, {
  id: "articleVersion",
  description: "保存のたびに version を 1 つ進める",
  when: always,
  check: ({ pre }) => Result.succeed({ next: { version: pre === null ? 1 : pre.version + 1 } }),
});
```

リポジトリは、読み込んだときの `pre.version` のままのときだけ更新します。更新した行が 0 件なら、検証のあとに別のリクエストが保存していたので失敗を返します。

```ts
export const articleRepository = {
  save: async (tx: Tx, p: Persistable<typeof article, "create" | "update">) => {
    const { pre, next, assertions } = open(p);
    if (assertions.length > 0) return Result.fail("UNSUPPORTED_ASSERTION");
    if (pre === null) {
      await tx.article.insert(next);
      return Result.succeed();
    }
    // UPDATE article SET ..., version = next.version WHERE id = next.id AND version = pre.version
    const updated = await tx.article.updateIfVersion(next, pre.version);
    return updated === 1 ? Result.succeed() : Result.fail("CONFLICT" as const);
  },
};
```

行ロックで直列にしたいときは、検証と保存を同じトランザクションの中で行い、port もそのトランザクションで読むようにします（[複数のレコードをまとめて更新する](#複数のレコードをまとめて更新する) の `articleDomainIn` を参照）。

### 関連レコードの値を確認する

ブログが投稿を受け付けていることを確認したあと、記事を保存するまでに受付が停止するかもしれません。ルールの `requires` で `assertUnchanged` を指定すると、実際に取得した値が保存時の確認対象になります。`check` と `provide` の書き方は変わりません。

上の `blogAcceptsPosts` では `requires: { findBlog: assertUnchanged(findBlog) }` を指定しています。以下でもルールと同じ `findBlog` を使います。保存側で同名の port を再定義すると参照が一致しません。

`DomainAssertion<typeof domain>` は、指定した port と取得時の値の組を表すユニオン型です。上の例だけなら `{ readonly port: typeof findBlog; readonly value: Blog }` になります。`domain` のほか、個別の rule、ruleset、modelRules、actionRules の戻り値からも型を取り出せます。

リポジトリは `open(p)` で保存対象と全条件を一緒に取り出し、書き込み時に条件を満たすようにします。`open` は条件を検証しません。`assertedValue` は指定した port と参照が一致するときだけ取得時の値を返します。

次は既存の記事を公開する例です。公開と同時に承認日時なども変えられるため、変更可能な全項目を `next` から書き込みます。想定外の条件を無視して保存しないよう、条件の数と参照先を確認します。

```ts
import { assertedValue, open, type Persistable } from "domain-rules";

const publish = async (tx: Tx, p: Persistable<typeof article, "update">) => {
  const { pre, next, assertions } = open(p);
  const [condition] = assertions;
  if (condition === undefined || assertions.length !== 1) return Result.fail("UNEXPECTED_ASSERTIONS");
  const blog = assertedValue(condition, findBlog);
  if (blog === undefined || blog.id !== next.blogId) return Result.fail("UNEXPECTED_BLOG");

  const updated = await tx.article.publishIfUnchanged(
    pre.id,
    blog.id,
    blog.acceptsPosts,
    pre.authorId,
    pre.status,
    pre.reviewerId,
    pre.slug,
    pre.publishAt,
    pre.approvedAt,
    next.status,
    next.reviewerId,
    next.slug,
    next.publishAt,
    next.approvedAt,
  );
  if (Result.isFailure(updated)) return updated;
  return updated.value === 1 ? Result.succeed() : Result.fail("CONFLICT");
};
```

`publishIfUnchanged` は次の PostgreSQL 文で更新件数を返します。ブログの受付状態と、検証の基準になった記事の全項目を照合します。削除や変更があれば更新件数は 0 件です。`approved_at` は NULL を許すので `IS NOT DISTINCT FROM` で比較します。別のトランザクションが更新完了までに受付状態を変更できないよう、同じ文の中でブログ行に [共有ロック](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS) を取ります。更新とイベント記録は同じトランザクションで行い、失敗時はロールバックします。

```sql
UPDATE articles AS a
SET status = $10, reviewer_id = $11, slug = $12, publish_at = $13, approved_at = $14
FROM (
  SELECT id FROM blogs
  WHERE id = $2 AND accepts_posts = $3
  FOR SHARE
) AS b
WHERE a.id = $1 AND a.blog_id = b.id AND a.author_id = $4
  AND a.status = $5 AND a.reviewer_id = $6 AND a.slug = $7
  AND a.publish_at = $8 AND a.approved_at IS NOT DISTINCT FROM $9
```

- `id` や `version` は必須ではありません。この例では受付状態が一度変わって元に戻っても保存できます。途中の更新も検出する場合は、取得時の値に更新のたびに変わる `version` を含めて比較します。
- port の戻り値は読み取り専用として扱います。`cached`、ルール、`assertions` は同じオブジェクトを参照します。ライブラリはこの値を複製・凍結しません。provider は返した値を後から書き換えず、更新時には新しい値を返してください。ルールやリポジトリでの誤った代入は、上の `Blog` のように戻り値の型に `readonly` を付けて防げます。入れ子のプロパティも個別に指定します。
- 同じ port でキャッシュを再利用した場合は 1 回、別々に取得した場合は取得ごとに記録します。
- `assertions` は読み取り専用の配列です。条件がなければ空配列です。複数の保存対象をまとめて処理する場合も、すべての条件を反映してください。
- `null` は記録しません。不在や検索結果の件数は保証できません。合計人数に上限があるなら、予約と同時に予約枠の人数と版を更新し、予約枠の更新自体にも楽観ロックをかけます。

### 複数のレコードをまとめて更新する

1 回のメソッド呼び出しが扱うのは 1 つのモデルかアクションです。まとめて更新するときは、ユースケース層でメソッドを対象の数だけ呼び、全部が通ってから 1 つのトランザクションで保存します。メソッドは保存をしないので、途中で失敗しても何も書き込まれていません。

```ts
export const publishAll = async (ids: readonly ArticleId[], actor: AppActor) => {
  const persistables: { id: ArticleId; value: Persistable<typeof article, "update"> }[] = [];
  for (const id of ids) {
    const r = await domain.article.update({ input: { ...articleUnchanged, id, status: "PUBLISHED" }, actor });
    if (Result.isFailure(r)) return Result.fail({ id, failure: r.error });
    persistables.push({ id, value: r.value.persistable });
  }
  return db.transactionResult(async (tx) => {
    for (const { id, value } of persistables) {
      const saved = await articleRepository.save(tx, value);
      if (Result.isFailure(saved)) return Result.fail({ id, failure: saved.error });
    }
    return Result.succeed();
  });
};
```

この書き方は、各項目の検証が互いに影響しないときに使えます。「1 つのブログに公開できる記事は 10 件まで」のようなルールは、port で公開済みの件数を読んで確かめますが、前の項目はまだ保存していないので、その分の 1 件が port の結果に入りません。このようなときは、1 件ずつ検証して保存し、その保存を次の項目の port から読めるようにします。トランザクションを受け取る provider で `bind` を作り（`bind` は呼び出しごとに作れます）、検証と保存を同じトランザクションの中で行います。

```ts
const articleDomainIn = (tx: Tx) =>
  bind([articleRules], {
    providers: [
      provide(findArticleById, (id) => articleRepository.findById(tx, id)),
      provide(countPublishedInBlog, (blogId) => articleRepository.countPublished(tx, blogId)),
      // ...ほかの port
      provide(clock, () => Date.now()),
    ],
  });

export const publishAll = (ids: readonly ArticleId[], actor: AppActor) =>
  db.transactionResult(async (tx) => {
    const domain = articleDomainIn(tx);
    for (const id of ids) {
      const r = await domain.article.update({ input: { ...articleUnchanged, id, status: "PUBLISHED" }, actor });
      if (Result.isFailure(r)) return Result.fail({ id, failure: r.error });
      const saved = await articleRepository.save(tx, r.value.persistable);
      if (Result.isFailure(saved)) return Result.fail({ id, failure: saved.error });
    }
    return Result.succeed();
  });
```

### API ごとに受け付ける項目を絞る

ルールはモデルごとに 1 つなので、「この API では公開だけを受け付ける」という制限はユースケース層の関数の引数の型で表します。

```ts
export const publishArticle = (input: { readonly id: ArticleId }, actor: AppActor) =>
  domain.article.update({ input: { ...articleUnchanged, id: input.id, status: "PUBLISHED" }, actor });
```

この関数の失敗の型には、公開の呼び出しで当たりうるルールの失敗だけが入ります（[呼び出し方による失敗の絞り込み](#呼び出し方による失敗の絞り込み)）。ユースケース層で失敗の型を書き直す必要はありません。

項目を指定したこと自体に意味があるルール（「一度決めたら変えられない」など）は、API ではなくモデルのルールとして [`given`](#組み込みの-when-ビルダー) で書きます。

### HTTP などのリクエストと結び付ける

リクエストのデコードと、失敗をレスポンスに変える処理はプレゼンテーション層に書きます。JSON の文字列を数値や `Date` に戻すような整形は、value スキーマではなくここで行います（[`model`](#モデルを定義する-model) を参照）。失敗は `step` で分岐できます。

```ts
const PublishAtBody = v.object({ publishAt: v.pipe(v.string(), v.isoTimestamp()) });

export const handlePatchPublishAt = async (params: { id: string }, body: unknown, actor: AppActor) => {
  const parsed = v.safeParse(PublishAtBody, body);
  if (!parsed.success) return { status: 400, body: parsed.issues };

  const r = await domain.article.update({
    input: { ...articleUnchanged, id: params.id, publishAt: Date.parse(parsed.output.publishAt) },
    actor,
  });
  if (Result.isSuccess(r)) {
    const saved = await db.transactionResult((tx) => articleRepository.save(tx, r.value.persistable));
    if (Result.isFailure(saved)) return { status: saved.error === "CONFLICT" ? 409 : 500 };
    return { status: 200 };
  }
  switch (r.error.step) {
    case "input":
      return { status: 400, body: r.error.error.issues };
    case "load":
      return { status: r.error.error === "ARTICLE_NOT_FOUND" ? 404 : 500 };
    case "memberOnly":
      return { status: 403 };
    default:
      return { status: 422, body: { step: r.error.step } };
  }
};
```

GraphQL のように成功と失敗を union 型で返せる層では、`@praha/byethrow` の `Result`（`{ type: "Success", value }` / `{ type: "Failure", error }`）を、失敗も含めてそのまま返せます。この場合、レスポンスへの変換は書かずに済みます。

### 時間がたったら状態を変える・処理をつなぐ

ライブラリは自分から動きません。時間がたったら状態を変えるには、定期実行のジョブが対象を探してメソッドを呼びます。遷移してよいかはふだんと同じルールが判定するので、ジョブ用の `actor` を決めて、ルールの側でその `actor` を許可します。

```ts
export const archiveOldArticles = async () => {
  const ids = await findArticlesToArchive(Date.now() - 365 * 24 * 60 * 60 * 1000);
  const failures = [];
  for (const id of ids) {
    const r = await domain.article.update({
      input: { ...articleUnchanged, id, status: "ARCHIVED" },
      actor: systemActor,
    });
    if (Result.isFailure(r)) {
      failures.push({ id, step: "update", failure: r.error });
      continue;
    }
    const saved = await db.transactionResult((tx) => articleRepository.save(tx, r.value.persistable));
    if (Result.isFailure(saved)) failures.push({ id, step: "save", failure: saved.error });
  }
  return failures.length === 0 ? Result.succeed() : Result.fail(failures);
};
```

記事ごとにトランザクションを分けているため、成功した記事は確定済みです。ルールや保存が `Failure` を返しても後続の記事を処理し、最後に失敗した ID、処理段階、理由をまとめて返します。再処理はこの一覧から対象を選びます。DB 接続断などの例外でジョブ自体が中断した場合は、次回の実行で対象を取り直します。

「公開されたら別の処理を始める」のように処理をつなぐときは、`emit` が返したイベントを配送したあと、受け取ったハンドラが次のメソッドを呼びます。

```ts
export const handleEvent = async (e: DomainEvent<typeof articleRules>) => {
  switch (e.type) {
    case "ARTICLE_PUBLISHED":
      return notifyReviewer(e.reviewerId, e.articleId);
    case "ARTICLE_DELETED":
      return;
  }
};
```

### port を並列に呼ぶ

ライブラリは port の呼び出しを並べ替えたり、まとめたりしません（`cached` は同じ引数の呼び出しを 1 回にするだけです）。独立した取得を並列に呼びたいときは、`check` や `fetch` の中で `Promise.all` を使います。

```ts
check: async ({ next }, { findUser }) => {
  const [author, reviewer] = await Promise.all([findUser(next.authorId), findUser(next.reviewerId)]);
  if (Result.isFailure(author)) return author;
  if (Result.isFailure(reviewer)) return reviewer;
  return author.value && reviewer.value ? Result.succeed() : Result.fail("USER_NOT_FOUND");
},
```

### イベントを配送する

`emit` が返したイベントを送る・キューに積むのは、ユースケース層や基盤の仕事です。保存に成功したときだけ配送したいときは、[`emit` の例](#条件に応じてイベントを発行する-emit) のように保存と同じトランザクションで outbox に記録し、別の処理が outbox から送ります。冪等キーや相関 ID が要るなら `event` に含めるか、outbox に書くときに付けます。

外部への送信に成功したときだけ状態を変えたいときは、メソッドが保存をしないことを使って、検証、送信、保存の順に呼べます。ただしこの順では、送信のあとに保存が失敗することがあります（[楽観ロック](#並行実行でも一意性などを守るtoctou) の `CONFLICT` など）。そのため使えるのは、送信を取り消せるか、残っても困らないときだけです。たとえば、記事に `coverImageKey` 項目があり、画像を外部ストレージに置けたらそのキーを保存する場合です。

```ts
const key = `covers/${crypto.randomUUID()}`;
const r = await domain.article.update({ input: { ...articleUnchanged, id, coverImageKey: key }, actor });
if (Result.isFailure(r)) return r;
const uploaded = await storage.put(key, image); // 検証を通ってから外部へ置く
if (Result.isFailure(uploaded)) return uploaded;
return db.transactionResult((tx) => articleRepository.save(tx, r.value.persistable));
```

画像のアップロードと DB のコミットは別々に完了します。保存が `Failure` を返した場合だけ画像を削除するコードでは、例外やプロセス停止で画像が残ります。一方、コミットの応答が届かなかっただけなら記事は画像を参照している可能性があります。

この例では、画像のキーをアップロードごとに発行し、ほかの書き込みで再利用しません。ストレージの `covers/` を定期的に走査し、次の手順で回収します。これなら例外でアプリが停止しても回収対象を見つけられます。

1. アップロード後の保存がまだ進行中のキーは保留します。保存の確定結果が不明な場合も、その書き込みが後からコミットされる可能性がなくなるまで待ちます。
2. 最新の確定状態を読める DB で、キーを参照する記事がないことを確認します。参照がある場合や照合に失敗した場合は削除しません。
3. 未参照の画像だけ削除します。削除に失敗したキーは次の走査で再試行します。

保存処理の終了を判定できない構成では、経過時間だけで削除を決めず、アップロードの処理状態を永続化して追跡します。

決済のように取り消せない送信は、この順にしません。先に「決済待ち」の状態を保存してから冪等キーを付けて送り、結果を次の `update` で保存します。送信の結果が分からないまま止まったときは、同じ冪等キーで送り直せます。
