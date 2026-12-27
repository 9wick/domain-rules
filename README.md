# Rule-based Domain-Driven Design for TypeScript.

ドメインを、ビジネスルールを中心に実装する。
domain-rules は、ビジネスルールをユースケースから独立して定義し、その適用を型によって保証するTypeScriptライブラリです。

- ビジネスルールはモデル単位で定義する
- ルール自身が必要な情報を取得する
- 値の導出と状態変化の妥当性をドメインで保証する
- ルールを通過した値だけを永続化する

## Motivation

ビジネスルールの多くは、特定の操作ではなく、モデルの状態や状態変化について定義されます。

例えば、記事管理システムには次のようなルールがあります。

- 公開済みの記事は承認済みでなければならない
- 著者とレビュアーは異なる人物でなければならない
- 公開後の記事のURLは管理者のみ変更できる
- 記事を公開できるのはレビュアーだけである

これらは、記事の作成・編集・公開といった操作とは独立したドメイン知識です。
しかし、一般的に使われているDDDは「操作/Action」を中心として実装し、これらのルールを個々のメソッドや関数に組み込むことになります。ルールを共通化したとしても、どの操作でどのルールを適用するかは、操作の実装に委ねられます。

モデルが満たすべきルールを定義することと、モデルに対する操作を定義することは、別の責務として扱えるのではないでしょうか。

domain-rules は、ビジネスルールそのものを実装の単位とします。

モデルに対して、どのような状態が許され、どのような状態変化が許され、どのような値が導出されるべきかを定義します。
操作は、そのルールのもとで実現されます。
これが domain-rules の設計思想です。

## Installation

```bash
pnpm add domain-rules @praha/byethrow
```

TypeScript、Zod v4またはValibot v1に対応しています。

## クイックスタート

記事を作成する前に「タイトルが空でないこと」を確かめ、ID を採番してから保存する例です。

```ts
import { Result } from "@praha/byethrow";
import * as v from "valibot";
import { always, bind, clock, domainDefinitionKit, modelRules, open, port, provide, rule, ruleset } from "domain-rules";

// 1. モデル・ポート・ルールを定義する
const { model } = domainDefinitionKit<{ actor: { id: string } }>();

const article = model({
  name: "article",
  schema: {
    key: v.object({ id: v.optional(v.string()) }), // 作成時はまだ id がない
    value: v.object({ title: v.string() }),
    persisted: v.object({ id: v.string(), title: v.string() }), // 保存するときは id が必須
  },
});

const newArticleId = port("newArticleId").of<() => string, never>();

const titleRequired = rule(article.onSave, {
  id: "titleRequired",
  description: "タイトルは空にできない",
  when: always,
  check: ({ next }) => (next.title.length > 0 ? Result.succeed() : Result.fail("TITLE_EMPTY")),
});

const assignId = rule(article.onSave, {
  id: "assignId",
  description: "ID を採番する",
  requires: { newArticleId },
  when: always,
  check: async (_, { newArticleId }) => {
    const id = await newArticleId();
    return Result.isFailure(id) ? id : Result.succeed({ next: { id: id.value } }); // next.id が string になる
  },
});

// assignId を外すと next が persisted の型を満たさず、ここでコンパイルエラーになる
const articleRules = modelRules(article).save(ruleset(titleRequired).add(assignId));

// 2. ポートの実装を注入する
const domain = bind([articleRules], {
  providers: [provide(newArticleId, () => Result.succeed(crypto.randomUUID())), provide(clock, () => Date.now())],
});

// 3. 実行する
const result = await domain.article.create({ input: { title: "Hello" }, actor: { id: "usr_1" } });

if (Result.isSuccess(result)) {
  const { next } = open(result.value.persistable); // { id: string; title: string }
  await db.article.insert(next);
}
```

## 詳細フロー

### Define rules, not operations

ビジネスルールを独立した単位として定義します。

例えば、投稿を受け付けていないブログでは記事を公開できない、というルールです。

```ts
const blogAcceptsPosts = rule(article.onSave, {
  id: "blogAcceptsPosts",
  description: "投稿を受け付けているブログだけ公開できる",
  requires: { findBlog },
  when: changed("status", { pre: NO_CONDITION, next: "PUBLISHED" }),

  check: async ({ next }, { findBlog }) => {
    const blog = await findBlog(next.blogId);

    if (Result.isFailure(blog)) return blog;

    return blog.value?.acceptsPosts ? Result.succeed() : Result.fail("BLOG_CLOSED");
  },
});
```

ルールは以下の知識を持ちます。

| 要素       | 意味                               |
| ---------- | ---------------------------------- |
| `when`     | いつ適用するか                     |
| `requires` | 何の情報が必要か                   |
| `check`    | 何が許されるか、どの値になるべきか |

データ取得の実装はPortを通じて外部から注入します。

ルール自身が必要な情報を知り、必要な場合にだけ取得します。

### One model, one ruleset

モデルに関するビジネスルールを一つのルールセットに集約します。

```ts
const articleRules = modelRules(article)
  .load(articleLoader)
  .save(
    ruleset(memberCanSave)
      .add(articleDefaults)
      .add(statusChangesAreAllowed)
      .add(articleImmutableFields)
      .add(blogExists)
      .add(reviewerExists)
      .add(authorIsNotReviewer)
      .add(onlyReviewerPublishes)
      .add(publishedIsApproved)
      .add(blogAcceptsPosts)
      .add(articleIdAssigned)
      .add(articlePublished),
  );
```

記事の作成、編集、公開など、異なる操作が同じルールセットを通過します。

操作を追加するたびに既存のビジネスルールを組み立て直す必要はありません。

それでも、メソッドが返しうる失敗の型は呼び出しごとに絞られます。更新では変えない項目を `NO_UPDATE` と書くので、その項目の変化を条件にしたルール（`immutable` など）の失敗は、公開の呼び出しの型に現れません。

```ts
const r = await domain.article.update({
  input: { ...articleUnchanged, id, status: "PUBLISHED" }, // articleUnchanged はすべての項目を NO_UPDATE にした値
  actor,
});
// r.error.step に "immutable" は入らない
```

### Derive values in the domain

ビジネスルールは、値の制約だけではありません。値を決定することもドメインの責務です。

例えば、注文金額は商品、数量、クーポンなどから導出されます。

注文金額をユースケースから直接指定するのではなく、ドメインルールによって決定します。

```ts
ruleset(calculatePricing).add(requestedTotalMustMatch);
```

ユーザーが同意した金額と、システムが計算した金額が一致することも、独立したビジネスルールとして表現できます。

### Make invalid persistence impossible

すべてのルールを通過した値は、`Persistable` として返されます。

```ts
const articleRepo = {
  save: async (value: Persistable<typeof article>) => {
    const { pre, next, actor } = open(value);

    await db.article.save(next);
  },
};
```

Repositoryが `Persistable` のみを受け取る設計にすることで、未検証の値を誤って保存することを型で防ぎます。

検証することを開発者の注意力に委ねるのではなく、アーキテクチャによって保証します。

参照したブログの状態が保存時にも有効であることを要求するには、ルールの `requires` に `{ findBlog: assertUnchanged(findBlog) }` と書きます。リポジトリは `openChecked` で参照先の値を確認してから保存します。[関連レコードの値を確認する](docs/guide.md#関連レコードの値を確認する)に実装例があります。

## Architecture

ユースケースは何を実現するかを決め、ドメインは何が許されるか、どのような状態になるべきかを決めます。

```
Usecase
    │
    │  Input / Actor
    ▼
Domain
    │
    ├── Ruleset
    │     ├── Rule A
    │     ├── Rule B ── Port ── Infrastructure
    │     ├── Rule C
    │     └── Emit Event
    │
    ▼
Persistable + Events
    │
    ▼
Usecase
    ├── Repository
    └── Effects
```

| Layer          | Responsibility                                           |
| -------------- | -------------------------------------------------------- |
| Usecase        | 操作の意図、トランザクション、永続化、Effectの実行       |
| Domain         | 必要な情報の取得、値の導出、ルールの適用、イベントの生成 |
| Infrastructure | Portの実装、データアクセス、外部システムとの接続         |

## Design philosophy

domain-rules は、DDDにおけるドメイン知識のカプセル化を、ルールを中心に実現するアプローチです。

|              | 操作中心のDDD        | Rule-Based DDD       |
| ------------ | -------------------- | -------------------- |
| 実装の中心   | ドメイン操作         | ビジネスルール       |
| ルールの適用 | 操作ごとに組み立てる | モデル単位で保証する |
| 情報の取得   | 主にユースケース     | ルール自身           |
| 状態の保証   | ドメイン操作の結果   | ルールセットの通過   |

domain-rules は、操作単位の処理の見通しやドメイン関数の純粋性よりも、ビジネス知識の凝集度とルール適用の一貫性を重視します。

すべてのドメイン操作を置き換える必要はありません。純粋なドメイン関数や既存のDDDの実装パターンと組み合わせることもできます。

## Documentation

- [利用ガイド](docs/guide.md)
- [設計思想とスコープ](docs/design.md)
- [実践的なドメイン定義例](test/blog/domain.ts)

## License

MIT
