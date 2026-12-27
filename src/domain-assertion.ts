import type { SealedAssertions } from "./method/seal.ts";
import type { RulePorts } from "./pipeline/rule.ts";
import type { RulesetAssertions } from "./pipeline/ruleset.ts";
import type { AssertionsOf } from "./port/port.ts";
import type { Success } from "./shared/result.ts";

type FromMethod<F> = F extends (...args: never[]) => Promise<infer R>
  ? R extends Success<infer S>
    ? SealedAssertions<S[keyof S]>
    : never
  : never;
type FromMethods<Ms> = FromMethod<Ms[keyof Ms]>;

export type DomainAssertion<X> = X extends { readonly kind: "rule" }
  ? AssertionsOf<RulePorts<X>>
  : X extends { readonly kind: "ruleset" }
    ? RulesetAssertions<X>
    : X extends { readonly resolveIn: (ctx: never) => infer Ms }
      ? FromMethods<Ms>
      : { readonly [K in keyof X]: FromMethods<X[K]> }[keyof X];
