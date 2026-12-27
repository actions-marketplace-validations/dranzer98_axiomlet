import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeWithImportClosure } from "../../src/core/index.js";

const typeOnlyRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "analyzers",
  "fixtures",
  "typeonly",
);

async function writeFiles(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "axiomlet-expand-"));
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolute = path.join(root, relativePath);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, contents, "utf8");
  }
  return root;
}

function resolvedImports(
  analysis: Awaited<ReturnType<typeof analyzeWithImportClosure>>,
  filePath: string,
): Array<string | undefined> {
  const file = analysis.files.find((entry) => entry.filePath === filePath);
  return (file?.imports ?? [])
    .filter((entry) => entry.viaReExport !== true)
    .map((entry) => entry.resolvedPath);
}

describe("analyzeWithImportClosure", () => {
  it("does not follow type-only imports into the closure", async () => {
    const analysis = await analyzeWithImportClosure({
      repositoryRoot: typeOnlyRoot,
      seedPaths: ["mixed.ts"],
    });

    const paths = analysis.files.map((file) => file.filePath).sort();
    // mixed imports value from b.js, so b.ts is followed; a.ts and c.ts are type-only only.
    expect(paths).toContain("mixed.ts");
    expect(paths).toContain("b.ts");
    expect(paths).not.toContain("a.ts");
    expect(paths).not.toContain("c.ts");
  });

  it("skips deleted-looking seeds that are not on disk by leaving them as read diagnostics only for existing seeds", async () => {
    const analysis = await analyzeWithImportClosure({
      repositoryRoot: typeOnlyRoot,
      seedPaths: ["mixed.ts", "does-not-exist.ts"],
    });
    expect(analysis.files.some((file) => file.filePath === "does-not-exist.ts")).toBe(true);
    expect(
      analysis.files.find((file) => file.filePath === "does-not-exist.ts")?.diagnostics?.[0]
        ?.severity,
    ).toBe("error");
  });

  it("resolves an extensionless TypeScript import to the TypeScript sibling over other languages", async () => {
    const root = await writeFiles({
      "src/app.ts": 'import { db } from "./db";\nexport const app = db;\n',
      "src/db.ts": "export const db = 1;\n",
      "src/db.h": "int db();\n",
      "src/db.go": "package src\n",
      "src/db.js": "export const db = 1;\n",
      "src/db.py": "db = 1\n",
    });
    const analysis = await analyzeWithImportClosure({
      repositoryRoot: root,
      seedPaths: ["src/app.ts"],
    });
    expect(resolvedImports(analysis, "src/app.ts")).toEqual(["src/db.ts"]);
  });

  it("resolves a .js specifier from TypeScript to the .ts source when both exist", async () => {
    const root = await writeFiles({
      "src/app.ts": 'import { db } from "./db.js";\nexport const app = db;\n',
      "src/db.ts": "export const db = 1;\n",
      "src/db.js": "export const db = 1;\n",
    });
    const analysis = await analyzeWithImportClosure({
      repositoryRoot: root,
      seedPaths: ["src/app.ts"],
    });
    expect(resolvedImports(analysis, "src/app.ts")).toEqual(["src/db.ts"]);
  });

  it("keeps JavaScript importers on the JavaScript file and falls back across the JS/TS family", async () => {
    const root = await writeFiles({
      "src/app.js": 'import { db } from "./db";\nimport { cache } from "./cache";\n',
      "src/db.js": "export const db = 1;\n",
      "src/db.ts": "export const db = 1;\n",
      "src/cache.ts": "export const cache = 1;\n",
      "src/cache.h": "int cache();\n",
    });
    const analysis = await analyzeWithImportClosure({
      repositoryRoot: root,
      seedPaths: ["src/app.js"],
    });
    expect(resolvedImports(analysis, "src/app.js")).toEqual(["src/db.js", "src/cache.ts"]);
  });

  it("resolves a Python relative import to the .py module over a same-named C source", async () => {
    const root = await writeFiles({
      "pkg/__init__.py": "",
      "pkg/app.py": "from .speedups import x\n",
      "pkg/speedups.py": "x = 1\n",
      "pkg/speedups.c": "int x;\n",
    });
    const analysis = await analyzeWithImportClosure({
      repositoryRoot: root,
      seedPaths: ["pkg/app.py"],
    });
    expect(resolvedImports(analysis, "pkg/app.py")).toEqual(["pkg/speedups.py"]);
  });
});
