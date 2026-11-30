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

```
import { Result } from "@praha/byethrow";
import * as v from "valibot";
import {
  always,
  bind,
  changed,
  clock,
  domainDefinitionKit,
  modelRules,
  open,
  port,
  provide,
  rule,
  ruleset,
  type Persistable,
  type Persisted,
} from "domain-rules";

// 1. モデル・ポート・ルールを定義する（ドメイン層）
// actor の型はここで1回だけ決める。rule の check はこの型の actor を受け取る
const { model } = domainDefinitionKit<{ actor: { readonly id: string } }>();

// key はモデルを特定する項目、value はモデルが持つ項目。update では value を変える項目だけ渡せる
const articleKey = v.object({ id: v.optional(v.string()) });
const articleValue = v.object({
  title: v.pipe(v.string(), v.minLength(1)),
  status: v.picklist(["DRAFT", "PUBLISHED"]),
});

const article = model({
  name: "article",
  schema: {
    key: articleKey,
    value: articleValue,
    persisted: v.object({ ...articleValue.entries, id: v.string() }),
  },
});

const findArticleById = port("findArticleById").of<(id: string) => Persisted<typeof article> | null, never>();
const newArticleId = port("newArticleId").of<() => string, never>();

const publishRequiresLongTitle = rule(article.onSave, {
  id: "publishRequiresLongTitle",
  description: "公開時はタイトルが5文字以上",
  when: changed("status", { next: "PUBLISHED" }),
  check: ({ next }) => (next.title.length >= 5 ? Result.succeed() : Result.fail("TITLE_TOO_SHORT")),
});

const assignArticleId = rule(article.onSave, {
  id: "assignArticleId",
  description: "ID を確定する",
  requires: { newArticleId },
  when: always,
  check: async ({ pre }, { newArticleId }) => {
    if (pre !== null) return Result.succeed({ next: { id: pre.id } });
    const id = await newArticleId();
    return Result.isFailure(id) ? id : Result.succeed({ next: { id: id.value } });
  },
});

const articleRules = modelRules(article)
  .load({
    requires: { findArticleById },
    // 既存の値の取り方と、見つからないときの失敗は利用者が決める
    fetch: async ({ input }, { findArticleById }) => {
      const found = await findArticleById(input.id);
      if (Result.isFailure(found)) return found;
      return found.value ? Result.succeed(found.value) : Result.fail("ARTICLE_NOT_FOUND");
    },
  })
  .save(ruleset(publishRequiresLongTitle).add(assignArticleId));

// リポジトリ（永続化層）は検証済みの値（Persistable）だけを受け取り、中で封を開けて保存する
const articleRepo = {
  findById: async (id: string) => Result.succeed(await db.article.findById(id)),
  save: async (p: Persistable<typeof article, "create" | "update">) => {
    const { next } = open(p); // next は Persisted<typeof article> 型
    await db.article.save(next);
  },
};

// 2. provider を注入して呼び出し可能な API を組み立てる（起動時 / DI）
const domain = bind([articleRules], {
  providers: [
    provide(findArticleById, (id) => articleRepo.findById(id)),
    provide(newArticleId, () => Result.succeed(crypto.randomUUID())),
    provide(clock, () => Date.now()),
  ],
});

// 3. 実行し、検証済みの値を封をしたままリポジトリへ渡す（Usecase）
const result = await domain.article.create({
  input: { title: "Hello domain-rules", status: "DRAFT" },
  actor: { id: "usr_1" },
});

if (Result.isSuccess(result)) {
  // 封を開けずにそのままリポジトリへ渡す。並んで返る result.value.events は emit が発行したイベント
  await articleRepo.save(result.value.persistable);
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
  when: changed("status", { next: "PUBLISHED" }),

  check: async ({ next }, { findBlog }) => {
    const blog = await findBlog(next.blogId);

    if (Result.isFailure(blog)) return blog;

    return blog.value?.acceptsPosts
      ? Result.succeed()
      : Result.fail("BLOG_CLOSED");
  },
});
```

ルールは以下の知識を持ちます。

| 要素         | 意味                |
| ---------- | ----------------- |
| `when`     | いつ適用するか           |
| `requires` | 何の情報が必要か          |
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
      .add(articlePublished)
  );
```

記事の作成、編集、公開など、異なる操作が同じルールセットを通過します。

操作を追加するたびに既存のビジネスルールを組み立て直す必要はありません。

### Derive values in the domain

ビジネスルールは、値の制約だけではありません。値を決定することもドメインの責務です。

例えば、注文金額は商品、数量、クーポンなどから導出されます。

注文金額をユースケースから直接指定するのではなく、ドメインルールによって決定します。

```ts
ruleset(calculatePricing)
  .add(requestedTotalMustMatch)
```

ユーザーが同意した金額と、システムが計算した金額が一致することも、独立したビジネスルールとして表現できます。

### Make invalid persistence impossible

すべてのルールを通過した値は、`Persistable` として返されます。

```ts
const articleRepo = {
  save: async (
    value: Persistable<typeof article>
  ) => {
    const { pre, next, actor } = open(value);

    await db.article.save(next);
  },
};
```

Repositoryが `Persistable` のみを受け取る設計にすることで、未検証の値を誤って保存することを型で防ぎます。

検証することを開発者の注意力に委ねるのではなく、アーキテクチャによって保証します。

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

| Layer          | Responsibility               |
| -------------- | ---------------------------- |
| Usecase        | 操作の意図、トランザクション、永続化、Effectの実行 |
| Domain         | 必要な情報の取得、値の導出、ルールの適用、イベントの生成 |
| Infrastructure | Portの実装、データアクセス、外部システムとの接続   |

## Design philosophy

domain-rules は、DDDにおけるドメイン知識のカプセル化を、ルールを中心に実現するアプローチです。

|        | 操作中心のDDD   | Rule-Centric DDD |
| ------ | ---------- | ---------------- |
| 実装の中心  | ドメイン操作     | ビジネスルール          |
| ルールの適用 | 操作ごとに組み立てる | モデル単位で保証する       |
| 情報の取得  | 主にユースケース   | ルール自身            |
| 状態の保証  | ドメイン操作の結果  | ルールセットの通過        |

domain-rules は、操作単位の処理の見通しやドメイン関数の純粋性よりも、ビジネス知識の凝集度とルール適用の一貫性を重視します。

すべてのドメイン操作を置き換える必要はありません。純粋なドメイン関数や既存のDDDの実装パターンと組み合わせることもできます。



## Documentation

- [利用ガイド](docs/guide.md)
- [設計思想とスコープ](docs/design.md)
- [実践的なドメイン定義例](test/blog/domain.ts)

## License

MIT
