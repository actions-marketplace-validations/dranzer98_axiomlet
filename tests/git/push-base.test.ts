import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePushBase, revisionHasFile } from "../../src/git/push-base.js";
import { commitAll, createTempRepo, gitMutate, writeRepoFile } from "./temp-repo.js";

async function withRemote(root: string): Promise<string> {
  const remote = await mkdtemp(path.join(os.tmpdir(), "axiomlet-remote-"));
  await gitMutate(remote, ["init", "--bare", "-b", "main"]);
  await gitMutate(root, ["remote", "add", "origin", remote]);
  return remote;
}

describe("resolvePushBase", () => {
  it("returns undefined for a first push of the default branch with no other base", async () => {
    const { root } = await createTempRepo();
    expect(await resolvePushBase(root)).toBeUndefined();
  });

  it("prefers the branch upstream", async () => {
    const { root } = await createTempRepo();
    await withRemote(root);
    await gitMutate(root, ["push", "-u", "origin", "main"]);
    await gitMutate(root, ["checkout", "-b", "feature"]);
    await gitMutate(root, ["push", "-u", "origin", "feature"]);
    expect(await resolvePushBase(root)).toEqual({ ref: "origin/feature", source: "upstream" });
  });

  it("falls back to the local default branch for a new branch", async () => {
    const { root } = await createTempRepo();
    await gitMutate(root, ["checkout", "-b", "feature"]);
    expect(await resolvePushBase(root)).toEqual({ ref: "main", source: "default-branch" });
  });

  it("uses master when main does not exist", async () => {
    const { root } = await createTempRepo();
    await gitMutate(root, ["branch", "-m", "main", "master"]);
    await gitMutate(root, ["checkout", "-b", "feature"]);
    expect(await resolvePushBase(root)).toEqual({ ref: "master", source: "default-branch" });
  });

  it("uses origin/HEAD before local branches", async () => {
    const { root } = await createTempRepo();
    await withRemote(root);
    await gitMutate(root, ["push", "origin", "main:trunk"]);
    await gitMutate(root, ["remote", "set-head", "origin", "trunk"]);
    await gitMutate(root, ["checkout", "-b", "feature"]);
    expect(await resolvePushBase(root)).toEqual({
      ref: "origin/trunk",
      source: "default-branch",
    });
  });

  it("compares the default branch against its remote copy when it has no upstream", async () => {
    const { root } = await createTempRepo();
    await withRemote(root);
    await gitMutate(root, ["push", "origin", "main"]);
    expect(await resolvePushBase(root)).toEqual({
      ref: "origin/main",
      source: "default-branch",
    });
  });
});

describe("revisionHasFile", () => {
  it("reports whether a blob exists at a revision", async () => {
    const { root } = await createTempRepo();
    expect(await revisionHasFile(root, "HEAD", "README.md")).toBe(true);
    expect(await revisionHasFile(root, "HEAD", ".axiomlet.yml")).toBe(false);
    await writeRepoFile(root, ".axiomlet.yml", "version: 1\nrules: {}\n");
    await commitAll(root, "config");
    expect(await revisionHasFile(root, "HEAD", ".axiomlet.yml")).toBe(true);
    expect(await revisionHasFile(root, "HEAD~1", ".axiomlet.yml")).toBe(false);
  });
});
