// The settings file (`#config`, lib/config.ts): angel.config.ts through package.json "imports" (what
// Node's test runner reads), and next.config.ts aliases it to sterling.config.ts in a copy that still
// has only the name from before N.1c (docs/RENAME-INTERNAL.md). Declared here rather than in tsconfig
// paths (the bundler's resolver takes one target per path), so the app typechecks with either file.
declare module "#config" {
  const config: import("./config.ts").ConfigFile;
  export default config;
}
