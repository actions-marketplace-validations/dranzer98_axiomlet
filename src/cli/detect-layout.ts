import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { globToRegExp, mapGlobPath } from "../shared/glob.js";

/** Deepest directory level the init scan descends into (repository root is level 0). */
export const DETECT_MAX_DEPTH = 8;
/** File cap for the init scan so huge trees stay fast; the scan stops collecting after this. */
export const DETECT_MAX_FILES = 20_000;

const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "vendor",
  "bower_components",
  "jspm_packages",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "bin",
  "obj",
  "venv",
  "__pycache__",
  "site-packages",
  "tmp",
  "temp",
]);

export interface RepoTree {
  /** Repository-relative file paths (forward slashes), sorted. */
  files: string[];
  /** Repository-relative directory paths (forward slashes), sorted. */
  directories: string[];
  /** True when the scan stopped at {@link DETECT_MAX_FILES}. */
  truncated: boolean;
}

interface IgnoreNames {
  anywhere: Set<string>;
  rootOnly: Set<string>;
}

/**
 * Read plain names from the root `.gitignore` (for example `dist/`, `/generated`, `.env`).
 * Lines with wildcards, nested paths, or negation are left to the built-in skip list.
 */
async function readRootIgnoreNames(root: string): Promise<IgnoreNames> {
  const names: IgnoreNames = { anywhere: new Set(), rootOnly: new Set() };
  let text: string;
  try {
    text = await readFile(path.join(root, ".gitignore"), "utf8");
  } catch {
    return names;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith("!")) {
      continue;
    }
    const anchored = line.startsWith("/");
    line = line.replace(/^\/+/, "").replace(/\/+$/, "");
    if (line.length === 0 || /[*?[\]/\\]/.test(line)) {
      continue;
    }
    (anchored ? names.rootOnly : names.anywhere).add(line);
  }
  return names;
}

function isSkippedEntry(name: string, depth: number, ignore: IgnoreNames): boolean {
  if (ignore.anywhere.has(name) || (depth === 1 && ignore.rootOnly.has(name))) {
    return true;
  }
  return false;
}

/**
 * Deterministic, offline, bounded scan of a repository tree for `axiomlet init`.
 * Skips dot directories, dependency/build/cache folders, and plain names from the root
 * `.gitignore`. Symlinks are skipped.
 */
export async function scanRepositoryTree(
  root: string,
  limits: { maxDepth?: number; maxFiles?: number } = {},
): Promise<RepoTree> {
  const maxDepth = limits.maxDepth ?? DETECT_MAX_DEPTH;
  const maxFiles = limits.maxFiles ?? DETECT_MAX_FILES;
  const ignore = await readRootIgnoreNames(root);
  const files: string[] = [];
  const directories: string[] = [];
  let truncated = false;

  const queue: Array<{ relative: string; depth: number }> = [{ relative: "", depth: 0 }];
  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await readdir(path.join(root, current.relative), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const childDepth = current.depth + 1;
    for (const entry of entries) {
      if (isSkippedEntry(entry.name, childDepth, ignore)) {
        continue;
      }
      const relative = current.relative === "" ? entry.name : `${current.relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name)) {
          continue;
        }
        directories.push(relative);
        if (childDepth < maxDepth) {
          queue.push({ relative, depth: childDepth });
        }
      } else if (entry.isFile()) {
        if (files.length >= maxFiles) {
          truncated = true;
          break;
        }
        files.push(relative);
      }
    }
  }

  const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return { files: files.sort(byCodeUnit), directories: directories.sort(byCodeUnit), truncated };
}

export interface DetectedTestMapping {
  source: string;
  test: string;
  /** Source files whose mapped test path already exists. */
  pairs: number;
  /** Source files matching `source` (test files excluded). */
  sources: number;
  /** Test files match the source glob too (colocated or nested `__tests__`). */
  colocated: boolean;
}

export interface DetectedSuppression {
  reason: string;
  paths: string[];
}

export interface DetectedMigrationMapping {
  when: string;
  require: string[];
  note: string;
}

export interface MigrationSuggestion {
  inputs: string[];
  outputs: string[];
  note: string;
}

export interface DetectedLayer {
  name: string;
  path: string;
  rank: number;
}

export interface DetectedLayout {
  testMappings: DetectedTestMapping[];
  /** Test files exist and follow a different layout than the sources. Rendered commented. */
  testHints: DetectedTestMapping[];
  suppressions: DetectedSuppression[];
  migrationMappings: DetectedMigrationMapping[];
  migrationSuggestions: MigrationSuggestion[];
  layers: { parent: string; layers: DetectedLayer[] } | undefined;
  generatedPaths: string[];
  truncated: boolean;
}

const JS_EXTENSIONS = ["ts", "tsx", "js", "jsx"] as const;
const JS_TEST_SUFFIXES = ["test", "spec"] as const;
const SEPARATE_TEST_DIRECTORIES = ["tests", "test", "__tests__"] as const;

function isTestFile(filePath: string): boolean {
  const base = filePath.slice(filePath.lastIndexOf("/") + 1);
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) {
    return true;
  }
  if (/^test_.*\.py$/.test(base) || /_test\.(py|go)$/.test(base)) {
    return true;
  }
  return /(^|\/)(tests?|__tests__)\//.test(filePath);
}

function joinGlob(parent: string, child: string): string {
  return parent === "" ? child : `${parent}/${child}`;
}

interface TestCandidate {
  key: string;
  source: string;
  test: string;
  colocated: boolean;
}

function jsSourceRoots(tree: RepoTree): Array<{ root: string; parent: string }> {
  const roots: Array<{ root: string; parent: string }> = [];
  const dirSet = new Set(tree.directories);
  for (const root of ["src", "lib", "app"]) {
    if (dirSet.has(root)) {
      roots.push({ root, parent: "" });
    }
  }
  for (const workspace of ["packages", "apps"]) {
    const pattern = globToRegExp(`${workspace}/*/src`);
    if (tree.directories.some((dir) => pattern.test(dir))) {
      roots.push({ root: `${workspace}/*/src`, parent: `${workspace}/*` });
    }
  }
  return roots;
}

function pythonSourceRoots(tree: RepoTree): string[] {
  const fileSet = new Set(tree.files);
  const roots: string[] = [];
  const dirSet = new Set(tree.directories);
  if (dirSet.has("src")) {
    roots.push("src");
  }
  for (const dir of tree.directories) {
    const segments = dir.split("/");
    const isSrcPackage = segments.length === 2 && segments[0] === "src";
    const isTopPackage = segments.length === 1 && !/^(tests?|docs?|scripts|examples)$/.test(dir);
    if ((isSrcPackage || isTopPackage) && fileSet.has(`${dir}/__init__.py`)) {
      roots.push(dir);
    }
  }
  if (dirSet.has("app") && !roots.includes("app")) {
    roots.push("app");
  }
  return roots;
}

function testCandidates(tree: RepoTree): TestCandidate[] {
  const candidates: TestCandidate[] = [];
  for (const { root, parent } of jsSourceRoots(tree)) {
    for (const ext of JS_EXTENSIONS) {
      for (const suffix of JS_TEST_SUFFIXES) {
        for (const dir of SEPARATE_TEST_DIRECTORIES) {
          candidates.push({
            key: ext,
            source: `${root}/**/*.${ext}`,
            test: `${joinGlob(parent, dir)}/**/*.${suffix}.${ext}`,
            colocated: false,
          });
        }
        candidates.push({
          key: ext,
          source: `${root}/**/*.${ext}`,
          test: `${root}/**/*.${suffix}.${ext}`,
          colocated: true,
        });
        candidates.push({
          key: ext,
          source: `${root}/**/*.${ext}`,
          test: `${root}/**/__tests__/*.${suffix}.${ext}`,
          colocated: true,
        });
      }
    }
  }
  for (const root of pythonSourceRoots(tree)) {
    for (const dir of ["tests", "test"]) {
      candidates.push({
        key: "py",
        source: `${root}/**/*.py`,
        test: `${dir}/**/test_*.py`,
        colocated: false,
      });
      candidates.push({
        key: "py",
        source: `${root}/**/*.py`,
        test: `${dir}/**/*_test.py`,
        colocated: false,
      });
    }
    candidates.push({
      key: "py",
      source: `${root}/**/*.py`,
      test: `${root}/**/test_*.py`,
      colocated: true,
    });
    candidates.push({
      key: "py",
      source: `${root}/**/*.py`,
      test: `${root}/**/*_test.py`,
      colocated: true,
    });
  }
  if (tree.files.some((file) => file.endsWith(".go"))) {
    candidates.push({ key: "go", source: "**/*.go", test: "**/*_test.go", colocated: true });
  }
  return candidates;
}

interface ScoredCandidate extends TestCandidate {
  pairs: number;
  sources: number;
  tests: number;
}

function isUntestedSource(filePath: string, generated: readonly RegExp[]): boolean {
  if (filePath.endsWith(".d.ts") || filePath.endsWith("/__init__.py")) {
    return true;
  }
  return generated.some((pattern) => pattern.test(filePath));
}

function scoreCandidate(
  candidate: TestCandidate,
  files: readonly string[],
  fileSet: ReadonlySet<string>,
  generated: readonly RegExp[],
): ScoredCandidate {
  const sourcePattern = globToRegExp(candidate.source);
  const testPattern = globToRegExp(candidate.test);
  const ext = `.${candidate.key}`;
  let pairs = 0;
  let sources = 0;
  let tests = 0;
  for (const file of files) {
    if (!file.endsWith(ext)) {
      continue;
    }
    if (testPattern.test(file)) {
      tests += 1;
    }
    if (isTestFile(file) || isUntestedSource(file, generated) || !sourcePattern.test(file)) {
      continue;
    }
    sources += 1;
    const mapped = mapGlobPath(file, candidate.source, candidate.test);
    if (mapped !== undefined && fileSet.has(mapped)) {
      pairs += 1;
    }
  }
  return { ...candidate, pairs, sources, tests };
}

function toMapping(candidate: ScoredCandidate): DetectedTestMapping {
  return {
    source: candidate.source,
    test: candidate.test,
    pairs: candidate.pairs,
    sources: candidate.sources,
    colocated: candidate.colocated,
  };
}

function detectTests(
  tree: RepoTree,
  fileSet: ReadonlySet<string>,
  generatedPaths: readonly string[],
): Pick<DetectedLayout, "testMappings" | "testHints" | "suppressions"> {
  const generated = generatedPaths.map((glob) => globToRegExp(glob));
  const best = new Map<string, ScoredCandidate>();
  const bestHint = new Map<string, ScoredCandidate>();
  for (const candidate of testCandidates(tree)) {
    const scored = scoreCandidate(candidate, tree.files, fileSet, generated);
    if (scored.sources === 0) {
      continue;
    }
    const current = best.get(scored.key);
    if (scored.pairs > 0 && (current === undefined || scored.pairs > current.pairs)) {
      best.set(scored.key, scored);
    }
    const hint = bestHint.get(scored.key);
    if (scored.tests > 0 && (hint === undefined || scored.tests > hint.tests)) {
      bestHint.set(scored.key, scored);
    }
  }

  const testMappings: DetectedTestMapping[] = [];
  const testHints: DetectedTestMapping[] = [];
  const keys = [...new Set([...best.keys(), ...bestHint.keys()])].sort();
  for (const key of keys) {
    const active = best.get(key);
    if (active !== undefined) {
      testMappings.push(toMapping(active));
      continue;
    }
    const hint = bestHint.get(key);
    if (hint !== undefined) {
      testHints.push(toMapping(hint));
    }
  }

  const suppressions: DetectedSuppression[] = [];
  const colocatedPaths = testMappings
    .filter((mapping) => mapping.colocated)
    .map((mapping) =>
      mapping.test.includes("/__tests__/")
        ? `${mapping.test.slice(0, mapping.test.indexOf("/__tests__/"))}/__tests__/**`
        : mapping.test,
    );
  if (colocatedPaths.length > 0) {
    suppressions.push({
      reason: "Test files sit next to sources and match the source glob; they are tests.",
      paths: [...new Set(colocatedPaths)],
    });
  }

  const markerPaths: string[] = [];
  for (const mapping of testMappings) {
    const sourcePattern = globToRegExp(mapping.source);
    const root = mapping.source.slice(0, mapping.source.indexOf("**/"));
    for (const marker of ["__init__.py", "*.d.ts"]) {
      const markerGlob = `${root}**/${marker}`;
      const markerPattern = globToRegExp(markerGlob);
      if (tree.files.some((file) => sourcePattern.test(file) && markerPattern.test(file))) {
        markerPaths.push(markerGlob);
      }
    }
  }
  for (const generatedPath of generatedPaths) {
    const generatedPattern = globToRegExp(generatedPath);
    const covered = testMappings.some((mapping) => {
      const sourcePattern = globToRegExp(mapping.source);
      return tree.files.some((file) => generatedPattern.test(file) && sourcePattern.test(file));
    });
    if (covered) {
      markerPaths.push(generatedPath);
    }
  }
  if (markerPaths.length > 0) {
    suppressions.push({
      reason:
        "Package markers, type declarations, and generated code sit outside the one-test-per-source convention.",
      paths: [...new Set(markerPaths)],
    });
  }

  return { testMappings, testHints, suppressions };
}

function detectMigrations(
  tree: RepoTree,
  fileSet: ReadonlySet<string>,
): Pick<DetectedLayout, "migrationMappings" | "migrationSuggestions"> {
  const migrationMappings: DetectedMigrationMapping[] = [];
  const migrationSuggestions: MigrationSuggestion[] = [];
  const dirSet = new Set(tree.directories);
  const claimed = new Set<string>();

  const upDownDirs = new Set<string>();
  for (const file of tree.files) {
    if (file.endsWith(".up.sql") && fileSet.has(`${file.slice(0, -".up.sql".length)}.down.sql`)) {
      upDownDirs.add(path.posix.dirname(file));
    }
  }
  for (const dir of [...upDownDirs].sort()) {
    const prefix = dir === "." ? "" : `${dir}/`;
    migrationMappings.push({
      when: `${prefix}*.up.sql`,
      require: [`${prefix}*.down.sql`],
      note: "Each .up.sql migration ships with its matching .down.sql file.",
    });
    claimed.add(dir);
  }

  for (const schema of ["db/schema.rb", "db/structure.sql"]) {
    const hasRailsMigrations = tree.files.some((file) => /^db\/migrate\/[^/]+\.rb$/.test(file));
    if (hasRailsMigrations && fileSet.has(schema)) {
      migrationMappings.push({
        when: "db/migrate/*.rb",
        require: [schema],
        note: `New Rails migrations in db/migrate/ ship with the regenerated ${schema}.`,
      });
      claimed.add("db/migrate");
      break;
    }
  }

  for (const file of tree.files) {
    if (path.posix.basename(file) !== "schema.prisma") {
      continue;
    }
    const dir = path.posix.dirname(file);
    const prefix = dir === "." ? "" : `${dir}/`;
    const migrationsDir = `${prefix}migrations`;
    const migrationPattern = globToRegExp(`${migrationsDir}/*/migration.sql`);
    if (!tree.files.some((candidate) => migrationPattern.test(candidate))) {
      continue;
    }
    migrationMappings.push({
      when: `${migrationsDir}/*/migration.sql`,
      require: [file],
      note: `New Prisma migrations in ${migrationsDir}/ ship with a ${file} change.`,
    });
    migrationSuggestions.push({
      inputs: [file],
      outputs: [`${migrationsDir}/**`],
      note: `A ${file} change adds a migration under ${migrationsDir}/ in the same patch.`,
    });
    claimed.add(migrationsDir);
  }

  const modelsGuess =
    tree.files.find((file) => path.posix.basename(file) === "models.py") ??
    tree.directories.find((dir) => path.posix.basename(dir) === "models");
  for (const dir of tree.directories) {
    if (claimed.has(dir) || !fileSet.has(`${dir}/env.py`) || !dirSet.has(`${dir}/versions`)) {
      continue;
    }
    const inputs =
      modelsGuess === undefined
        ? ["path/to/models/**"]
        : modelsGuess.endsWith(".py")
          ? [modelsGuess]
          : [`${modelsGuess}/**`];
    migrationSuggestions.push({
      inputs,
      outputs: [`${dir}/versions/**`],
      note: `Alembic detected at ${dir}/. A model change adds a revision under ${dir}/versions/. Point inputs at your SQLAlchemy models.`,
    });
    claimed.add(dir);
  }

  const djangoApps = tree.directories.filter(
    (dir) =>
      path.posix.basename(dir) === "migrations" &&
      !claimed.has(dir) &&
      fileSet.has(`${dir}/__init__.py`) &&
      tree.files.some((file) => file.startsWith(`${dir}/0`) && file.endsWith(".py")),
  );
  if (djangoApps.length > 0) {
    migrationSuggestions.push({
      inputs: ["**/models.py"],
      outputs: ["**/migrations/*.py"],
      note: "Django migrations detected. A models.py change adds a migration in the same patch.",
    });
    for (const dir of djangoApps) {
      claimed.add(dir);
    }
  }

  const genericDirs = tree.directories.filter((dir) => {
    if (claimed.has(dir) || [...claimed].some((owner) => dir.startsWith(`${owner}/`))) {
      return false;
    }
    const base = path.posix.basename(dir);
    if (base !== "migrations" && dir !== "db/migrate") {
      return false;
    }
    return tree.files.some((file) => file.startsWith(`${dir}/`));
  });
  for (const dir of genericDirs.slice(0, 3)) {
    migrationSuggestions.push({
      inputs: ["path/to/schema/**"],
      outputs: [`${dir}/**`],
      note: `Migrations folder detected at ${dir}/. Point inputs at the files that define your schema.`,
    });
  }

  return { migrationMappings, migrationSuggestions };
}

const LAYER_RANKS: ReadonlyMap<string, number> = new Map([
  ["domain", 0],
  ["entities", 0],
  ["core", 0],
  ["application", 1],
  ["usecases", 1],
  ["use-cases", 1],
  ["use_cases", 1],
  ["services", 1],
  ["infrastructure", 2],
  ["infra", 2],
  ["adapters", 2],
  ["persistence", 2],
  ["repositories", 2],
  ["api", 3],
  ["ui", 3],
  ["presentation", 3],
  ["web", 3],
  ["controllers", 3],
  ["handlers", 3],
  ["http", 3],
  ["interfaces", 3],
]);

function detectLayers(tree: RepoTree): DetectedLayout["layers"] {
  const byParent = new Map<string, DetectedLayer[]>();
  for (const dir of tree.directories) {
    const slash = dir.lastIndexOf("/");
    const parent = slash === -1 ? "" : dir.slice(0, slash);
    if (parent.split("/").length > 3) {
      continue;
    }
    const name = dir.slice(slash + 1);
    const rank = LAYER_RANKS.get(name);
    if (rank === undefined) {
      continue;
    }
    const layers = byParent.get(parent) ?? [];
    layers.push({ name, path: dir, rank });
    byParent.set(parent, layers);
  }

  let chosen: { parent: string; layers: DetectedLayer[] } | undefined;
  for (const [parent, layers] of [...byParent.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (new Set(layers.map((layer) => layer.rank)).size < 2) {
      continue;
    }
    if (chosen === undefined || layers.length > chosen.layers.length) {
      chosen = { parent, layers };
    }
  }
  if (chosen === undefined) {
    return undefined;
  }
  const sorted = [...chosen.layers].sort((a, b) =>
    a.rank !== b.rank ? a.rank - b.rank : a.name < b.name ? -1 : 1,
  );
  return { parent: chosen.parent, layers: sorted };
}

function detectGeneratedPaths(tree: RepoTree): string[] {
  return tree.directories
    .filter((dir) => /^(generated|__generated__)$/.test(path.posix.basename(dir)))
    .filter((dir, _index, all) => !all.some((other) => dir.startsWith(`${other}/`)))
    .slice(0, 5)
    .map((dir) => `${dir}/**`);
}

const NON_PRODUCT_DIRECTORY =
  /(^|\/)(tests?|__tests__|examples?|samples?|fixtures?|__fixtures__|testdata|docs?)(\/|$)/;

/** Tree without example, fixture, docs, and test folders, for migration, generated, and layer detection. */
function productTree(tree: RepoTree): RepoTree {
  return {
    files: tree.files.filter((file) => !NON_PRODUCT_DIRECTORY.test(path.posix.dirname(file))),
    directories: tree.directories.filter((dir) => !NON_PRODUCT_DIRECTORY.test(dir)),
    truncated: tree.truncated,
  };
}

/**
 * Inspect a repository tree and describe the policy `axiomlet init` can suggest for it.
 */
export async function detectRepositoryLayout(root: string): Promise<DetectedLayout> {
  const tree = await scanRepositoryTree(root);
  const fileSet = new Set(tree.files);
  const product = productTree(tree);
  const generatedPaths = detectGeneratedPaths(product);
  return {
    ...detectTests(tree, fileSet, generatedPaths),
    ...detectMigrations(product, new Set(product.files)),
    layers: detectLayers(product),
    generatedPaths,
    truncated: tree.truncated,
  };
}

export function hasDetections(layout: DetectedLayout): boolean {
  return (
    layout.testMappings.length > 0 ||
    layout.testHints.length > 0 ||
    layout.migrationMappings.length > 0 ||
    layout.migrationSuggestions.length > 0 ||
    layout.layers !== undefined ||
    layout.generatedPaths.length > 0
  );
}

function q(value: string): string {
  return JSON.stringify(value);
}

function flow(values: readonly string[]): string {
  return `[${values.map(q).join(", ")}]`;
}

function commentBlock(lines: readonly string[]): string[] {
  return lines.map((line) => (line.length === 0 ? "  #" : `  # ${line}`));
}

function layerSuggestion(layers: NonNullable<DetectedLayout["layers"]>): string[] {
  const where = layers.parent === "" ? "the repository root" : `${layers.parent}/`;
  const body = ["architecture-boundaries:", "  severity: error", "  options:", "    layers:"];
  for (const layer of layers.layers) {
    const allowed = layers.layers
      .filter((other) => other.rank < layer.rank || other.name === layer.name)
      .map((other) => other.name);
    body.push(`      - name: ${q(layer.name)}`);
    body.push(`        paths: ${flow([`${layer.path}/**`])}`);
    body.push(`        mayImport: ${flow(allowed)}`);
  }
  return [
    `  # Layer folders detected under ${where}. Each layer imports itself and the layers`,
    "  # listed above it. Review the directions, then uncomment to enforce them.",
    ...commentBlock(body),
  ];
}

function migrationSuggestionBlock(suggestions: readonly MigrationSuggestion[]): string[] {
  const lines = [
    "  # Migration coupling: a schema change ships with a new migration. Review the inputs,",
    "  # then uncomment to enforce it.",
  ];
  const body = ["generated-files:", "  severity: error", "  options:", "    groups:"];
  for (const suggestion of suggestions) {
    body.push(`      # ${suggestion.note}`);
    body.push(`      - inputs: ${flow(suggestion.inputs)}`);
    body.push(`        outputs: ${flow(suggestion.outputs)}`);
  }
  return [...lines, ...commentBlock(body)];
}

function testHintBlock(hints: readonly DetectedTestMapping[]): string[] {
  const body = ["required-tests:", "  severity: error", "  options:", "    mappings:"];
  for (const hint of hints) {
    body.push(`      - source: ${q(hint.source)}`);
    body.push(`        test: ${q(hint.test)}`);
    body.push("        mode: exists-and-changed");
  }
  return [
    "  # Test files detected, and their paths follow a different layout than the sources.",
    "  # Adjust the globs so each source maps to its test file, then uncomment.",
    ...commentBlock(body),
  ];
}

/**
 * Render a starter `.axiomlet.yml` from detected layout facts.
 * Active rules use only high-confidence signals; everything else is commented out.
 */
export function renderDetectedConfig(layout: DetectedLayout): string {
  const active: string[][] = [];
  const suggestions: string[][] = [];

  if (layout.testMappings.length > 0) {
    const block = [
      "  # Tests: a changed source file needs its test file to exist and change in the same patch.",
      "  required-tests:",
      "    severity: error",
      "    options:",
      "      mappings:",
    ];
    for (const mapping of layout.testMappings) {
      block.push(
        `        # ${mapping.pairs} of ${mapping.sources} source files already have a matching test.`,
      );
      block.push(`        - source: ${q(mapping.source)}`);
      block.push(`          test: ${q(mapping.test)}`);
      block.push("          mode: exists-and-changed");
    }
    active.push(block);
  } else if (layout.testHints.length > 0) {
    suggestions.push(testHintBlock(layout.testHints));
  }

  if (layout.migrationMappings.length > 0) {
    const block = [
      "  # Migrations: a new migration file ships with its companion in the same patch.",
      "  required-migrations:",
      "    severity: error",
      "    options:",
      "      mappings:",
    ];
    for (const mapping of layout.migrationMappings) {
      block.push(`        # ${mapping.note}`);
      block.push(`        - when: ${q(mapping.when)}`);
      block.push("          require:");
      for (const required of mapping.require) {
        block.push(`            - ${q(required)}`);
      }
    }
    active.push(block);
  }

  if (layout.generatedPaths.length > 0) {
    active.push([
      "  # Generated code: edits under these folders report a warning, since a tool rewrites them.",
      "  protected-paths:",
      "    severity: warning",
      "    options:",
      "      paths:",
      ...layout.generatedPaths.map((value) => `        - ${q(value)}`),
    ]);
  }

  if (layout.migrationSuggestions.length > 0) {
    suggestions.push(migrationSuggestionBlock(layout.migrationSuggestions));
  }
  if (layout.layers !== undefined) {
    suggestions.push(layerSuggestion(layout.layers));
  }

  const lines = [
    "# Axiomlet engineering policy configuration",
    "# Generated by `axiomlet init` from the repository layout. Review each rule before committing.",
    "# Docs: https://github.com/dranzer98/axiomlet/blob/main/docs/configuration.md",
    "# Rules: run `axiomlet rules` or see docs/rules.md",
    "version: 1",
    "",
  ];

  if (active.length === 0) {
    lines.push("# Every suggestion below is commented out. To enable one, replace `{}` with the");
    lines.push("# uncommented rule block.");
    lines.push("rules: {}");
  } else {
    lines.push("rules:");
  }
  const blocks = [...active, ...suggestions];
  blocks.forEach((block, index) => {
    if (index > 0 || active.length === 0) {
      lines.push("");
    }
    lines.push(...block);
  });

  if (layout.suppressions.length > 0) {
    lines.push("");
    lines.push("suppressions:");
    for (const suppression of layout.suppressions) {
      lines.push("  - rule: required-tests");
      lines.push(`    reason: ${q(suppression.reason)}`);
      lines.push("    paths:");
      for (const value of suppression.paths) {
        lines.push(`      - ${q(value)}`);
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * One line per detected fact for the `axiomlet init` summary.
 */
export function describeLayout(layout: DetectedLayout): string[] {
  const lines: string[] = [];
  for (const mapping of layout.testMappings) {
    lines.push(
      `required-tests: ${mapping.source} -> ${mapping.test} (${mapping.pairs}/${mapping.sources} sources paired)`,
    );
  }
  for (const mapping of layout.migrationMappings) {
    lines.push(`required-migrations: ${mapping.when} -> ${mapping.require.join(", ")}`);
  }
  if (layout.generatedPaths.length > 0) {
    lines.push(`protected-paths (warning): ${layout.generatedPaths.join(", ")}`);
  }
  for (const hint of layout.testHints) {
    lines.push(`suggestion, commented out: required-tests ${hint.source} -> ${hint.test}`);
  }
  if (layout.migrationSuggestions.length > 0) {
    const outputs = layout.migrationSuggestions.flatMap((suggestion) => suggestion.outputs);
    lines.push(`suggestion, commented out: generated-files for ${outputs.join(", ")}`);
  }
  if (layout.layers !== undefined) {
    const names = layout.layers.layers.map((layer) => layer.path).join(", ");
    lines.push(`suggestion, commented out: architecture-boundaries for ${names}`);
  }
  if (layout.suppressions.length > 0) {
    const paths = layout.suppressions.flatMap((suppression) => suppression.paths);
    lines.push(`suppressions: required-tests on ${paths.join(", ")}`);
  }
  return lines;
}
