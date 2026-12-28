/** Minimal declarations for jsfive 0.4.2, which ships no TypeScript types. */
declare module "jsfive" {
  export class Group {
    name: string;
    readonly keys: string[];
    readonly attrs: Record<string, unknown>;
    get(path: string): unknown;
  }

  export class File extends Group {
    constructor(buffer: ArrayBuffer, filename?: string);
  }

  export class Dataset {
    name: string;
    readonly shape: number[];
    readonly dtype: string | unknown[];
    readonly attrs: Record<string, unknown>;
    readonly fillvalue: unknown;
    readonly value: unknown;
  }

  export const Filters: Map<number, unknown>;
}
