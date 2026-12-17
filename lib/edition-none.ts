import type { EditionModule } from "./edition.ts";

// What the `@angelmail/edition` alias points at when this copy has no edition package (the public
// repo, or a build with SM_CORE_ONLY=1): nothing, so every extension point keeps its self-host
// default (lib/edition.ts). next.config.ts and tsconfig.json pick this file or cloud/index.ts.
export const editionModule: EditionModule | null = null;
