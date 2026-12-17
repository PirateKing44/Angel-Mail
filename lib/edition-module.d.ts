// The `@angelmail/edition` module (lib/edition.ts): next.config.ts aliases it to cloud/index.ts when
// the private cloud package is in this copy, else to lib/edition-none.ts. Declared here rather than in
// tsconfig paths, so the core typechecks the same with or without cloud/ (both files declare this export).
declare module "@angelmail/edition" {
  export const editionModule: import("./edition.ts").EditionModule | null;
}
