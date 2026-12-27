import { spawn } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXIT_ERROR, EXIT_SUCCESS, EXIT_VIOLATIONS } from "../../src/cli/exit-codes.js";
import { runCli } from "../../src/cli/run.js";
import { commitAll, createTempRepo, gitMutate, writeRepoFile } from "../git/temp-repo.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const hookScript = path.join(repoRoot, "integrations", "git-hooks", "pre-push");

const POLICY = [
  "version: 1",
  "rules:",
  "  no-forbidden-imports:",
  "    options:",
  "      forbidden:",
  "        - lodash",
  "",
].join("\n");

async function repoWithRemote(): Promise<string> {
  const { root } = await createTempRepo();
  const remote = await mkdtemp(path.join(os.tmpdir(), "axiomlet-remote-"));
  await gitMutate(remote, ["init", "--bare", "-b", "main"]);
  await gitMutate(root, ["remote", "add", "origin", remote]);
  await writeRepoFile(root, ".axiomlet.yml", POLICY);
  await commitAll(root, "policy");
  await gitMutate(root, ["push", "-u", "origin", "main"]);
  return root;
}

describe("axiomlet check --pre-push", () => {
  it("checks only commits not yet on the upstream", async () => {
    const root = await repoWithRemote();
    await gitMutate(root, ["checkout", "-b", "feature"]);
    await writeRepoFile(root, "src/old.ts", 'import _ from "lodash";\n');
    await commitAll(root, "pushed already");
    await gitMutate(root, ["push", "-u", "origin", "feature"]);
    await writeRepoFile(root, "src/new.ts", "export const ok = 1;\n");
    await commitAll(root, "not pushed yet");

    const result = await runCli(["check", "--pre-push"], { cwd: root });
    expect(result.stdout).toMatch(/Push base: origin\/feature \(upstream\)/);
    expect(result.stdout).toMatch(/Changed files \(base origin\/feature\): 1/);
    expect(result.exitCode).toBe(EXIT_SUCCESS);
  });

  it("checks a new branch against the default branch", async () => {
    const root = await repoWithRemote();
    await gitMutate(root, ["checkout", "-b", "feature"]);
    await writeRepoFile(root, "src/a.ts", 'import _ from "lodash";\n');
    await commitAll(root, "violation");

    const result = await runCli(["check", "--pre-push"], { cwd: root });
    expect(result.stdout).toMatch(/Push base: main \(default branch; no upstream set\)/);
    expect(result.stdout).toMatch(/no-forbidden-imports src\/a\.ts/);
    expect(result.exitCode).toBe(EXIT_VIOLATIONS);
  });

  it("leaves uncommitted edits out of the push range", async () => {
    const root = await repoWithRemote();
    await writeRepoFile(root, "src/dirty.ts", 'import _ from "lodash";\n');

    const result = await runCli(["check", "--pre-push"], { cwd: root });
    expect(result.stdout).toMatch(/Changed files \(base origin\/main\): 0/);
    expect(result.exitCode).toBe(EXIT_SUCCESS);
  });

  it("uses HEAD policy when the push base has no .axiomlet.yml", async () => {
    const { root } = await createTempRepo();
    await gitMutate(root, ["checkout", "-b", "adopt"]);
    await writeRepoFile(root, ".axiomlet.yml", POLICY);
    await writeRepoFile(root, "src/a.ts", 'import _ from "lodash";\n');
    await commitAll(root, "adopt axiomlet");

    const result = await runCli(["check", "--pre-push"], { cwd: root });
    expect(result.stdout).toMatch(/Push base has no \.axiomlet\.yml; using the policy committed/);
    expect(result.stdout).toMatch(/Policy source: HEAD/);
    expect(result.exitCode).toBe(EXIT_VIOLATIONS);
  });

  it("skips when there is nothing to compare against", async () => {
    const { root } = await createTempRepo();
    await writeRepoFile(root, ".axiomlet.yml", POLICY);
    await commitAll(root, "policy");

    const result = await runCli(["check", "--pre-push"], { cwd: root });
    expect(result.exitCode).toBe(EXIT_SUCCESS);
    expect(result.stdout).toMatch(/No push base found/);
  });

  it("rejects --pre-push with --staged or --base", async () => {
    const { root } = await createTempRepo();
    for (const extra of [["--staged"], ["--base", "main"]]) {
      const result = await runCli(["check", "--pre-push", ...extra], { cwd: root });
      expect(result.exitCode).toBe(EXIT_ERROR);
      expect(result.stderr).toMatch(/--pre-push cannot be combined/);
    }
  });
});

interface HookRun {
  code: number;
  stdout: string;
  stderr: string;
}

async function runHook(root: string, stdin: string): Promise<HookRun> {
  const bin = await mkdtemp(path.join(os.tmpdir(), "axiomlet-fake-bin-"));
  const fake = path.join(bin, "axiomlet");
  await writeFile(fake, '#!/usr/bin/env bash\necho "fake-axiomlet $*"\n', "utf8");
  await chmod(fake, 0o755);
  return await new Promise<HookRun>((resolve, reject) => {
    const child = spawn("bash", [hookScript, "origin", "unused-url"], {
      cwd: root,
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}` },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
    child.stdin.end(stdin);
  });
}

describe("integrations/git-hooks/pre-push", () => {
  it("runs check --pre-push when the push includes HEAD", async () => {
    const { root } = await createTempRepo();
    const head = (await gitMutate(root, ["rev-parse", "HEAD"])).trim();
    const zero = "0".repeat(40);
    const result = await runHook(root, `refs/heads/main ${head} refs/heads/main ${zero}\n`);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("fake-axiomlet check --pre-push\n");
  });

  it("skips branch deletions and pushes of other refs", async () => {
    const { root } = await createTempRepo();
    const first = (await gitMutate(root, ["rev-parse", "HEAD"])).trim();
    await writeRepoFile(root, "next.txt", "next\n");
    await commitAll(root, "next");
    const zero = "0".repeat(40);

    const deletion = await runHook(root, `(delete) ${zero} refs/heads/old ${first}\n`);
    expect(deletion.code).toBe(0);
    expect(deletion.stdout).toBe("");
    expect(deletion.stderr).toMatch(/skipping the pre-push check/);

    const otherRef = await runHook(root, `refs/heads/old ${first} refs/heads/old ${zero}\n`);
    expect(otherRef.code).toBe(0);
    expect(otherRef.stdout).toBe("");
  });

  it("runs the check when invoked without ref lines", async () => {
    const { root } = await createTempRepo();
    const result = await runHook(root, "");
    expect(result.stdout).toBe("fake-axiomlet check --pre-push\n");
  });
});
