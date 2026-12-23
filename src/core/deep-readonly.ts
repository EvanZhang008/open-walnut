/**
 * The type of a frozen value (task-cache-rows.ts freezes the tasks it hands out).
 */

/** `T` with every array and object in it read only, nested too: what a frozen value is. */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown ? T
  : T extends readonly (infer U)[] ? readonly DeepReadonly<U>[]
  : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;
