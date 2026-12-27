import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("GitHub Action manifest", () => {
  it("defines a composite action with required metadata and inputs", async () => {
    const text = await readFile(path.join(repoRoot, "action.yml"), "utf8");
    const manifest = parseYaml(text) as {
      name: string;
      description: string;
      author: string;
      branding: { icon: string; color: string };
      inputs: Record<string, { default?: string; description?: string }>;
      outputs: Record<string, unknown>;
      runs: { using: string };
    };

    expect(manifest.name).toBe("Axiomlet Policy Check");
    expect(manifest.description.length).toBeGreaterThan(10);
    expect(manifest.author).toBe("Axiomlet");
    expect(manifest.branding.icon).toBe("check-square");
    expect(manifest.branding.color).toBe("blue");
    expect(manifest.runs.using).toBe("composite");
    expect(manifest.inputs["version"]?.default).toBe("1.1.1");
    expect(manifest.inputs["sarif-file"]).toBeDefined();
    expect(manifest.inputs["fail-on-findings"]?.default).toBe("true");
    expect(manifest.inputs["base"]?.default).toBe("");
    expect(manifest.inputs["base"]?.description ?? "").toContain("GITHUB_BASE_REF");
    expect(manifest.outputs["exit-code"]).toBeDefined();
    expect(manifest.outputs["sarif-file"]).toBeDefined();
    expect(text).toContain("AXIOMLET_INPUT_BASE:");
    expect(text).toContain('BASE_REF="${AXIOMLET_INPUT_BASE}"');
  });

  it("keeps root and action/action.yml identical for Marketplace and path pins", async () => {
    const root = await readFile(path.join(repoRoot, "action.yml"), "utf8");
    const nested = await readFile(path.join(repoRoot, "action", "action.yml"), "utf8");
    expect(nested).toBe(root);
  });
});

describe("pre-commit hook definitions", () => {
  it("exports staged and pre-push hooks that run the project-installed CLI", async () => {
    const text = await readFile(path.join(repoRoot, ".pre-commit-hooks.yaml"), "utf8");
    const hooks = parseYaml(text) as Array<{
      id: string;
      entry: string;
      language: string;
      pass_filenames?: boolean;
      additional_dependencies?: string[];
      stages?: string[];
    }>;

    const staged = hooks.find((hook) => hook.id === "axiomlet");
    const push = hooks.find((hook) => hook.id === "axiomlet-pre-push");
    expect(staged?.entry).toBe("npx --no-install axiomlet check --staged");
    expect(push?.entry).toBe("npx --no-install axiomlet check --pre-push");
    // Without explicit stages pre-commit runs a hook at every installed stage, so
    // the staged check would also run (against an empty index) at push time.
    expect(staged?.stages).toEqual(["pre-commit"]);
    expect(push?.stages).toEqual(["pre-push"]);
    for (const hook of [staged, push]) {
      // `language: node` installs this repository as a git dependency, which has no
      // compiled dist/ and therefore no axiomlet bin.
      expect(hook?.language).toBe("system");
      expect(hook?.pass_filenames).toBe(false);
      expect(hook?.additional_dependencies).toBeUndefined();
    }
  });
});
