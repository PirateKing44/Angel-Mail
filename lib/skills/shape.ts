// Small checks for a skill's typed input (lib/skillrun.ts SkillDef.input.check): the material code
// gathered is the shape the prompt expects, before anything is built from it. Each throws a plain
// Error naming the field; a bad input is a bug in the caller, never the model's fault.

export type Obj = Record<string, unknown>;

export function obj(v: unknown, at: string): Obj {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${at}: expected an object`);
  return v as Obj;
}
export function str(o: Obj, k: string, at: string): string {
  if (typeof o[k] !== "string") throw new Error(`${at}.${k}: expected text`);
  return o[k] as string;
}
export function num(o: Obj, k: string, at: string): number {
  if (typeof o[k] !== "number" || !Number.isFinite(o[k])) throw new Error(`${at}.${k}: expected a number`);
  return o[k] as number;
}
export function bool(o: Obj, k: string, at: string): boolean {
  if (typeof o[k] !== "boolean") throw new Error(`${at}.${k}: expected true or false`);
  return o[k] as boolean;
}
export function list<T>(o: Obj, k: string, at: string, each: (v: unknown, at: string) => T): T[] {
  if (!Array.isArray(o[k])) throw new Error(`${at}.${k}: expected a list`);
  (o[k] as unknown[]).forEach((v, i) => each(v, `${at}.${k}[${i}]`));
  return o[k] as T[];
}
export const text = (v: unknown, at: string) => {
  if (typeof v !== "string") throw new Error(`${at}: expected text`);
  return v;
};

// JSON-schema pieces for the input schemas.
export const S = {
  str: { type: "string" },
  num: { type: "number" },
  bool: { type: "boolean" },
  strs: { type: "array", items: { type: "string" } },
  obj: (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: "object", properties, required }),
  list: (items: unknown) => ({ type: "array", items }),
};
