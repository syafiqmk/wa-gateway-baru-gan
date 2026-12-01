import type { Context, Env, Input, MiddlewareHandler, ValidationTargets } from "hono";
import { HTTPException } from "hono/http-exception";
import { validator } from "hono/validator";
import type { z, ZodError, ZodType } from "zod";

type Hook<T, E extends Env, P extends string, O = {}> = (
  result:
    | { success: true; data: T }
    | { success: false; error: ZodError; data: T },
  c: Context<E, P>
) =>
  | Response
  | void
  | Promise<Response | void>;

type HasUndefined<T> = undefined extends T ? true : false;

/**
 * Zod 4 rewrote its default messages ("Invalid input: expected string, received undefined"),
 * and no longer exposes the received value on the issue. Keep the previous API wording by
 * looking the value up in the raw payload.
 */
function formatIssueMessage(issue: z.core.$ZodIssue | undefined, value: unknown): string {
  if (!issue) return "Invalid input";

  if (issue.code === "invalid_type") {
    const expected = (issue as { expected?: string }).expected ?? "value";
    const received = issue.path.reduce<unknown>(
      (acc, key) =>
        acc === null || acc === undefined || typeof acc !== "object"
          ? undefined
          : (acc as Record<string | number, unknown>)[key as string | number],
      value
    );

    // Zod 3 reported a bare "Required" for missing keys; keep that wording.
    if (received === undefined) return "Required";

    const receivedType =
      received === null ? "null" : Array.isArray(received) ? "array" : typeof received;

    return `Expected ${expected}, received ${receivedType}`;
  }

  return issue.message;
}

export const customValidator = <
  T extends ZodType,
  Target extends keyof ValidationTargets,
  E extends Env,
  P extends string,
  In = z.input<T>,
  Out = z.output<T>,
  I extends Input = {
    in: HasUndefined<In> extends true
      ? {
          [K in Target]?: K extends "json"
            ? In
            : HasUndefined<keyof ValidationTargets[K]> extends true
            ? { [K2 in keyof In]?: ValidationTargets[K][K2] }
            : { [K2 in keyof In]: ValidationTargets[K][K2] };
        }
      : {
          [K in Target]: K extends "json"
            ? In
            : HasUndefined<keyof ValidationTargets[K]> extends true
            ? { [K2 in keyof In]?: ValidationTargets[K][K2] }
            : { [K2 in keyof In]: ValidationTargets[K][K2] };
        };
    out: { [K in Target]: Out };
  },
  V extends I = I
>(
  target: Target,
  schema: T,
  hook?: Hook<z.infer<T>, E, P>
): MiddlewareHandler<E, P, V> =>
  // @ts-expect-error not typed well
  validator(target, async (value, c) => {
    const result = await schema.safeParseAsync(value);

    if (hook) {
      const hookResult = await hook({ data: value, ...result }, c);
      if (hookResult) {
        if (hookResult instanceof Response) {
          return hookResult;
        }

        if (typeof hookResult === "object" && hookResult !== null && "response" in hookResult) {
          return (hookResult as { response: Response }).response;
        }
      }
    }

    if (!result.success) {
      const issue = result.error.issues[0];
      throw new HTTPException(400, {
        message: `${formatIssueMessage(issue, value)} field '${issue?.path.join(".")}' on ${target}`,
      });
    }

    return result.data as z.infer<T>;
  });
