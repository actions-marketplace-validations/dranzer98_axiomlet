import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT_ERROR, EXIT_SUCCESS, EXIT_VIOLATIONS } from "../../src/cli/exit-codes.js";
import { runCli } from "../../src/cli/run.js";
import { commitAll, createTempRepo, writeRepoFile } from "../git/temp-repo.js";

describe("axiomlet packs integration", () => {
  it("applies a local pack and reports Packs loaded", async () => {
    const { root } = await createTempRepo();
    await mkdir(path.join(root, "packs", "strict"), { recursive: true });
    await writeFile(
      path.join(root, "packs", "strict", "axiomlet.pack.yml"),
      [
        "version: 1",
        "id: strict",
        "rules:",
        "  no-forbidden-imports:",
        "    severity: error",
        "    options:",
        "      forbidden:",
        "        - lodash",
        "",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(root, ".axiomlet.yml"),
      ["version: 1", "packs:", "  - ./packs/strict", "rules: {}", ""].join("\n"),
      "utf8",
    );
    await commitAll(root, "config");
    await writeRepoFile(root, "src/app.ts", 'import _ from "lodash";\nexport const x = _;\n');

    const result = await runCli(["check"], { cwd: root });
    expect(result.exitCode).toBe(EXIT_VIOLATIONS);
    expect(result.stdout).toMatch(/Packs loaded: 1/);
    expect(result.stdout).toMatch(/no-forbidden-imports/);
  });

  it("lets rules.<id>: false in repository config disable a pack rule", async () => {
    const { root } = await createTempRepo();
    await writeStrictPack(root);
    await writeFile(
      path.join(root, ".axiomlet.yml"),
      [
        "version: 1",
        "packs:",
        "  - ./packs/strict",
        "rules:",
        "  no-forbidden-imports: false",
        "",
      ].join("\n"),
      "utf8",
    );
    await commitAll(root, "config");
    await writeRepoFile(root, "src/app.ts", 'import _ from "lodash";\nexport const x = _;\n');

    const result = await runCli(["check"], { cwd: root });
    expect(result.stdout).not.toMatch(/no-forbidden-imports/);
    expect(result.exitCode).toBe(EXIT_SUCCESS);
  });

  it("lets a nested package config disable a pack rule for that package only", async () => {
    const { root } = await createTempRepo();
    await writeStrictPack(root);
    await writeFile(
      path.join(root, ".axiomlet.yml"),
      ["version: 1", "packs:", "  - ./packs/strict", "rules: {}", ""].join("\n"),
      "utf8",
    );
    await writeRepoFile(
      root,
      "packages/legacy/.axiomlet.yml",
      ["version: 1", "rules:", "  no-forbidden-imports: false", ""].join("\n"),
    );
    await commitAll(root, "config");
    await writeRepoFile(root, "packages/legacy/src/a.ts", 'import _ from "lodash";\n');
    await writeRepoFile(root, "src/app.ts", 'import _ from "lodash";\n');

    const result = await runCli(["check"], { cwd: root });
    expect(result.exitCode).toBe(EXIT_VIOLATIONS);
    expect(result.stdout).toMatch(/no-forbidden-imports src\/app\.ts/);
    expect(result.stdout).not.toMatch(/packages\/legacy\/src\/a\.ts/);
  });

  it("exits 2 when a pack is missing", async () => {
    const { root } = await createTempRepo();
    await writeFile(
      path.join(root, ".axiomlet.yml"),
      ["version: 1", "packs:", "  - ./packs/does-not-exist", "rules: {}", ""].join("\n"),
      "utf8",
    );
    await commitAll(root, "config");
    await writeRepoFile(root, "src/app.ts", "export {}\n");

    const result = await runCli(["check"], { cwd: root });
    expect(result.exitCode).toBe(EXIT_ERROR);
    expect(result.stderr).toMatch(/Policy pack not found|not found/i);
  });
});

async function writeStrictPack(root: string): Promise<void> {
  await mkdir(path.join(root, "packs", "strict"), { recursive: true });
  await writeFile(
    path.join(root, "packs", "strict", "axiomlet.pack.yml"),
    [
      "version: 1",
      "id: strict",
      "rules:",
      "  no-forbidden-imports:",
      "    severity: error",
      "    options:",
      "      forbidden:",
      "        - lodash",
      "",
    ].join("\n"),
    "utf8",
  );
}
