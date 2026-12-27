import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfigFileText } from "../../src/config/index.js";
import {
  detectRepositoryLayout,
  renderDetectedConfig,
  scanRepositoryTree,
} from "../../src/cli/detect-layout.js";
import { EXIT_SUCCESS, EXIT_VIOLATIONS } from "../../src/cli/exit-codes.js";
import { runCli } from "../../src/cli/run.js";
import { STARTER_AXIOMLET_YML } from "../../src/cli/scaffold.js";
import { getBuiltinRule } from "../../src/rules/index.js";
import { commitAll, createTempRepo, writeRepoFile } from "../git/temp-repo.js";

type Layout = Record<string, string>;

const TS_LAYOUT: Layout = {
  "package.json": '{ "name": "shop" }\n',
  "src/domain/user.ts": "export const user = 1;\n",
  "src/domain/order.ts": "export const order = 1;\n",
  "src/infra/db.ts": "export const db = 1;\n",
  "src/api/routes.ts": "export const routes = 1;\n",
  "src/generated/client.ts": "export const client = 1;\n",
  "src/types.d.ts": "export {};\n",
  "tests/domain/user.test.ts": "import '../../src/domain/user';\n",
  "tests/infra/db.test.ts": "import '../../src/infra/db';\n",
};

const TS_COLOCATED_LAYOUT: Layout = {
  "package.json": '{ "name": "web" }\n',
  "src/math.ts": "export const add = (a: number, b: number) => a + b;\n",
  "src/math.test.ts": "import { add } from './math';\n",
  "src/format.ts": "export const format = 1;\n",
};

const PYTHON_ALEMBIC_LAYOUT: Layout = {
  "pyproject.toml": '[project]\nname = "shop"\n',
  "alembic.ini": "[alembic]\n",
  "src/shop/__init__.py": "",
  "src/shop/cart.py": "def total():\n    return 0\n",
  "src/shop/models.py": "class Cart:\n    pass\n",
  "tests/test_cart.py": "from shop.cart import total\n",
  "alembic/env.py": "# alembic env\n",
  "alembic/versions/0001_init.py": "revision = '0001'\n",
};

const GO_LAYOUT: Layout = {
  "go.mod": "module example.com/svc\n\ngo 1.22\n",
  "cmd/app/main.go": "package main\n\nfunc main() {}\n",
  "internal/user/user.go": 'package user\n\nfunc Name() string { return "a" }\n',
  "internal/user/user_test.go": "package user\n",
};

const PRISMA_LAYOUT: Layout = {
  "package.json": '{ "name": "api" }\n',
  "prisma/schema.prisma": "model User {\n  id Int @id\n}\n",
  "prisma/migrations/20240101000000_init/migration.sql": "CREATE TABLE users (id int);\n",
  "prisma/migrations/migration_lock.toml": 'provider = "postgresql"\n',
  "src/index.ts": "export const start = 1;\n",
};

async function repoWith(layout: Layout): Promise<string> {
  const { root } = await createTempRepo();
  for (const [file, contents] of Object.entries(layout)) {
    await writeRepoFile(root, file, contents);
  }
  await commitAll(root, "layout");
  return root;
}

async function initAndRead(root: string, extra: string[] = []): Promise<string> {
  const result = await runCli(["init", ...extra], { cwd: root });
  expect(result.exitCode).toBe(EXIT_SUCCESS);
  return readFile(path.join(root, ".axiomlet.yml"), "utf8");
}

/** Parse, validate, and run every rule's option validator, as `axiomlet check` does. */
function expectLoadable(text: string): string[] {
  const { config } = parseConfigFileText(text, ".axiomlet.yml");
  for (const [ruleId, ruleConfig] of Object.entries(config.rules)) {
    const rule = getBuiltinRule(ruleId);
    expect(rule, ruleId).toBeDefined();
    rule!.validateOptions(ruleConfig.options ?? {});
  }
  return Object.keys(config.rules).sort();
}

/** Uncomment generated suggestion blocks (rule bodies only, explanations stay comments). */
function uncommentSuggestions(text: string): string {
  return text
    .replace("rules: {}", "rules:")
    .split("\n")
    .map((line) => {
      const match = /^ {2}# ([a-z-]+:$|\s.*)$/.exec(line);
      return match === null ? line : `  ${match[1]}`;
    })
    .join("\n");
}

function expectAscii(text: string): void {
  const nonAscii = [...text].filter((char) => char !== "\n" && (char < " " || char > "~"));
  expect(nonAscii).toEqual([]);
}

describe("axiomlet init layout detection", () => {
  it("writes an active required-tests mapping for a TypeScript tests/ layout", async () => {
    const root = await repoWith(TS_LAYOUT);
    const result = await runCli(["init"], { cwd: root });
    expect(result.exitCode).toBe(EXIT_SUCCESS);
    expect(result.stdout).toMatch(/Created \.axiomlet\.yml from the detected repository layout/);
    expect(result.stdout).toContain("required-tests: src/**/*.ts -> tests/**/*.test.ts");

    const text = await readFile(path.join(root, ".axiomlet.yml"), "utf8");
    expectAscii(text);
    expect(expectLoadable(text)).toEqual(["protected-paths", "required-tests"]);
    expect(text).toContain('- source: "src/**/*.ts"');
    expect(text).toContain('test: "tests/**/*.test.ts"');
    expect(text).toContain("mode: exists-and-changed");
    expect(text).toContain("# 2 of 4 source files already have a matching test.");
    expect(text).toContain('- "src/generated/**"');
    expect(text).toContain("# architecture-boundaries:");
    expect(text).toContain('#         paths: ["src/domain/**"]');
    expect(text).toContain('#         mayImport: ["domain", "infra"]');
    expect(text).toContain('- "src/**/*.d.ts"');

    const clean = await runCli(["check"], { cwd: root });
    expect(clean.exitCode).toBe(EXIT_SUCCESS);

    await writeRepoFile(root, "src/domain/user.ts", "export const user = 2;\n");
    const sourceOnly = await runCli(["check"], { cwd: root });
    expect(sourceOnly.exitCode).toBe(EXIT_VIOLATIONS);
    expect(sourceOnly.stdout).toContain('requires test file "tests/domain/user.test.ts"');

    await writeRepoFile(root, "tests/domain/user.test.ts", "// updated\n");
    await writeRepoFile(root, "src/generated/client.ts", "export const client = 2;\n");
    await writeRepoFile(root, "src/types.d.ts", "export type Id = string;\n");
    const withTest = await runCli(["check"], { cwd: root });
    expect(withTest.stdout).not.toMatch(/^error /m);
    expect(withTest.exitCode).toBe(EXIT_SUCCESS);
  });

  it("maps colocated TypeScript tests and suppresses findings on the tests themselves", async () => {
    const root = await repoWith(TS_COLOCATED_LAYOUT);
    const text = await initAndRead(root);
    expect(expectLoadable(text)).toEqual(["required-tests"]);
    expect(text).toContain('- source: "src/**/*.ts"');
    expect(text).toContain('test: "src/**/*.test.ts"');
    expect(text).toContain("suppressions:");
    expect(text).toContain('      - "src/**/*.test.ts"');

    await writeRepoFile(root, "src/math.ts", "export const add = 2;\n");
    await writeRepoFile(root, "src/math.test.ts", "// updated\n");
    const paired = await runCli(["check"], { cwd: root });
    expect(paired.exitCode).toBe(EXIT_SUCCESS);

    await writeRepoFile(root, "src/format.ts", "export const format = 2;\n");
    const missing = await runCli(["check"], { cwd: root });
    expect(missing.exitCode).toBe(EXIT_VIOLATIONS);
    expect(missing.stdout).toContain('requires test file "src/format.test.ts"');
  });

  it("detects a Python src layout with Alembic migrations", async () => {
    const root = await repoWith(PYTHON_ALEMBIC_LAYOUT);
    const text = await initAndRead(root);
    expectAscii(text);
    expect(expectLoadable(text)).toEqual(["required-tests"]);
    expect(text).toContain('- source: "src/shop/**/*.py"');
    expect(text).toContain('test: "tests/**/test_*.py"');
    expect(text).toContain('- "src/shop/**/__init__.py"');
    expect(text).toContain("# generated-files:");
    expect(text).toContain('#       - inputs: ["src/shop/models.py"]');
    expect(text).toContain('#         outputs: ["alembic/versions/**"]');

    await writeRepoFile(root, "src/shop/cart.py", "def total():\n    return 1\n");
    const missing = await runCli(["check"], { cwd: root });
    expect(missing.exitCode).toBe(EXIT_VIOLATIONS);
    expect(missing.stdout).toContain('requires test file "tests/test_cart.py"');

    await writeRepoFile(root, "tests/test_cart.py", "# updated\n");
    await writeRepoFile(root, "src/shop/__init__.py", "VERSION = 1\n");
    const paired = await runCli(["check"], { cwd: root });
    expect(paired.exitCode).toBe(EXIT_SUCCESS);
  });

  it("detects colocated Go tests", async () => {
    const root = await repoWith(GO_LAYOUT);
    const text = await initAndRead(root);
    expect(expectLoadable(text)).toEqual(["required-tests"]);
    expect(text).toContain('- source: "**/*.go"');
    expect(text).toContain('test: "**/*_test.go"');
    expect(text).toContain('      - "**/*_test.go"');
    expect(text).toContain("# 1 of 2 source files already have a matching test.");

    await writeRepoFile(root, "internal/user/user.go", "package user\n\nconst X = 1\n");
    await writeRepoFile(root, "internal/user/user_test.go", "package user\n\n// updated\n");
    const paired = await runCli(["check"], { cwd: root });
    expect(paired.exitCode).toBe(EXIT_SUCCESS);
  });

  it("writes a required-migrations rule for Prisma migrations", async () => {
    const root = await repoWith(PRISMA_LAYOUT);
    const text = await initAndRead(root);
    expect(expectLoadable(text)).toEqual(["required-migrations"]);
    expect(text).toContain('- when: "prisma/migrations/*/migration.sql"');
    expect(text).toContain('            - "prisma/schema.prisma"');
    expect(text).toContain('#       - inputs: ["prisma/schema.prisma"]');
    expect(text).toContain('#         outputs: ["prisma/migrations/**"]');
    expect(text).not.toContain("required-tests:");

    await writeRepoFile(
      root,
      "prisma/migrations/20240201000000_email/migration.sql",
      "ALTER TABLE users ADD email text;\n",
    );
    const missing = await runCli(["check"], { cwd: root });
    expect(missing.exitCode).toBe(EXIT_VIOLATIONS);
    expect(missing.stdout).toContain("prisma/schema.prisma");

    await writeRepoFile(
      root,
      "prisma/schema.prisma",
      "model User {\n  id Int @id\n  email String\n}\n",
    );
    const paired = await runCli(["check"], { cwd: root });
    expect(paired.exitCode).toBe(EXIT_SUCCESS);
  });

  it("falls back to the generic starter when nothing is detected", async () => {
    const { root } = await createTempRepo();
    const result = await runCli(["init"], { cwd: root });
    expect(result.exitCode).toBe(EXIT_SUCCESS);
    expect(result.stdout).toMatch(/^Created \.axiomlet\.yml\nEdit the file/);
    expect(await readFile(path.join(root, ".axiomlet.yml"), "utf8")).toBe(STARTER_AXIOMLET_YML);
  });

  it("writes the generic starter with --no-detect", async () => {
    const root = await repoWith(TS_LAYOUT);
    expect(await initAndRead(root, ["--no-detect"])).toBe(STARTER_AXIOMLET_YML);
  });

  it("keeps an existing config unless --force is passed", async () => {
    const root = await repoWith(TS_LAYOUT);
    await writeRepoFile(root, ".axiomlet.yml", "version: 1\nrules: {}\n");
    const again = await runCli(["init"], { cwd: root });
    expect(again.exitCode).not.toBe(EXIT_SUCCESS);
    expect(await readFile(path.join(root, ".axiomlet.yml"), "utf8")).toBe(
      "version: 1\nrules: {}\n",
    );
    const forced = await initAndRead(root, ["--force"]);
    expect(forced).toContain("required-tests:");
  });

  it("writes only commented suggestions as an empty rules map that check accepts", async () => {
    const root = await repoWith({
      "src/domain/user.ts": "export const user = 1;\n",
      "src/infrastructure/db.ts": "export const db = 1;\n",
    });
    const text = await initAndRead(root);
    expect(text).toContain("rules: {}");
    expect(expectLoadable(text)).toEqual([]);
    const check = await runCli(["check"], { cwd: root });
    expect(check.exitCode).toBe(EXIT_SUCCESS);
  });

  it("produces suggestions that validate once uncommented", async () => {
    for (const layout of [TS_LAYOUT, PYTHON_ALEMBIC_LAYOUT, PRISMA_LAYOUT]) {
      const root = await repoWith(layout);
      const text = await initAndRead(root);
      const uncommented = uncommentSuggestions(text);
      expect(uncommented).not.toBe(text);
      expectLoadable(uncommented);
    }
  });

  it("is deterministic across runs", async () => {
    const root = await repoWith({ ...TS_LAYOUT, ...PRISMA_LAYOUT });
    const first = renderDetectedConfig(await detectRepositoryLayout(root));
    const second = renderDetectedConfig(await detectRepositoryLayout(root));
    expect(second).toBe(first);
  });
});

describe("detectRepositoryLayout", () => {
  async function dirWith(layout: Layout): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), "axiomlet-detect-"));
    for (const [file, contents] of Object.entries(layout)) {
      await writeRepoFile(root, file, contents);
    }
    return root;
  }

  it("pairs up/down SQL migrations and Rails schema files", async () => {
    const root = await dirWith({
      "db/migrations/001_users.up.sql": "",
      "db/migrations/001_users.down.sql": "",
      "db/migrate/20240101_create_users.rb": "",
      "db/schema.rb": "",
    });
    const layout = await detectRepositoryLayout(root);
    expect(layout.migrationMappings.map(({ when, require }) => ({ when, require }))).toEqual([
      { when: "db/migrations/*.up.sql", require: ["db/migrations/*.down.sql"] },
      { when: "db/migrate/*.rb", require: ["db/schema.rb"] },
    ]);
    expectLoadable(renderDetectedConfig(layout));
  });

  it("suggests a commented rule for Django and generic migrations folders", async () => {
    const root = await dirWith({
      "shop/models.py": "",
      "shop/migrations/__init__.py": "",
      "shop/migrations/0001_initial.py": "",
      "server/migrations/20240101_users.js": "",
    });
    const layout = await detectRepositoryLayout(root);
    expect(layout.migrationMappings).toEqual([]);
    expect(layout.migrationSuggestions.map((suggestion) => suggestion.outputs)).toEqual([
      ["**/migrations/*.py"],
      ["server/migrations/**"],
    ]);
  });

  it("leaves example, fixture, and docs folders out of migration, generated, and layer rules", async () => {
    const root = await dirWith({
      "examples/demo/db/migrations/001_a.up.sql": "",
      "examples/demo/db/migrations/001_a.down.sql": "",
      "examples/demo/src/generated/client.ts": "",
      "tests/fixtures/app/src/domain/a.ts": "",
      "tests/fixtures/app/src/infra/b.ts": "",
      "docs/migrations/v2.md": "",
    });
    const layout = await detectRepositoryLayout(root);
    expect(layout.migrationMappings).toEqual([]);
    expect(layout.migrationSuggestions).toEqual([]);
    expect(layout.generatedPaths).toEqual([]);
    expect(layout.layers).toBeUndefined();
  });

  it("emits a commented test hint when test paths differ from source paths", async () => {
    const root = await dirWith({
      "src/user.ts": "",
      "tests/unit/account.test.ts": "",
    });
    const layout = await detectRepositoryLayout(root);
    expect(layout.testMappings).toEqual([]);
    expect(layout.testHints.map(({ source, test }) => ({ source, test }))).toEqual([
      { source: "src/**/*.ts", test: "tests/**/*.test.ts" },
    ]);
    const text = renderDetectedConfig(layout);
    expect(text).toContain("rules: {}");
    expectLoadable(uncommentSuggestions(text));
  });
});

describe("scanRepositoryTree", () => {
  it("skips dependency, build, dot, and .gitignore folders and stops at the depth bound", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axiomlet-scan-"));
    const files = [
      "src/a.ts",
      "node_modules/pkg/src/a.test.ts",
      "vendor/lib/x.go",
      "dist/a.js",
      ".git/HEAD",
      ".venv/lib/site.py",
      "scratch/notes.ts",
      "src/deep/1/2/3/4/5/6/7/8/far.ts",
      ".gitignore",
    ];
    for (const file of files) {
      await writeRepoFile(root, file, file === ".gitignore" ? "# local\n/scratch/\n*.log\n" : "");
    }
    const tree = await scanRepositoryTree(root);
    expect(tree.files).toEqual([".gitignore", "src/a.ts"]);
    expect(tree.directories).not.toContain("node_modules");
    expect(tree.directories).not.toContain("scratch");
    expect(tree.truncated).toBe(false);
  });

  it("caps the number of collected files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axiomlet-scan-"));
    for (const name of ["a.ts", "b.ts", "c.ts"]) {
      await writeRepoFile(root, `src/${name}`, "");
    }
    const tree = await scanRepositoryTree(root, { maxFiles: 2 });
    expect(tree.files).toEqual(["src/a.ts", "src/b.ts"]);
    expect(tree.truncated).toBe(true);
  });
});
