import { GitError, runGit } from "./exec.js";

export interface PushBase {
  /** Revision passed to `--base` (short name when unambiguous). */
  ref: string;
  /** `upstream` when `@{upstream}` resolved, otherwise `default-branch`. */
  source: "upstream" | "default-branch";
}

/** Default-branch candidates tried in order when the current branch has no upstream. */
const DEFAULT_BRANCH_REFS: ReadonlyArray<{ full: string; short: string }> = [
  { full: "refs/heads/main", short: "main" },
  { full: "refs/heads/master", short: "master" },
  { full: "refs/remotes/origin/main", short: "origin/main" },
  { full: "refs/remotes/origin/master", short: "origin/master" },
];

async function tryGit(repositoryRoot: string, args: string[]): Promise<string | undefined> {
  try {
    const output = (await runGit({ cwd: repositoryRoot, args })).trim();
    return output.length > 0 ? output : undefined;
  } catch (error) {
    if (error instanceof GitError) {
      return undefined;
    }
    throw error;
  }
}

async function commitOf(repositoryRoot: string, ref: string): Promise<string | undefined> {
  return tryGit(repositoryRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
}

/** Prefer the short name, falling back to the full ref when the short name is ambiguous. */
async function displayRef(
  repositoryRoot: string,
  fullRef: string,
  shortRef: string,
): Promise<string | undefined> {
  const commit = await commitOf(repositoryRoot, fullRef);
  if (commit === undefined) {
    return undefined;
  }
  const shortCommit = await commitOf(repositoryRoot, shortRef);
  return shortCommit === commit ? shortRef : fullRef;
}

/**
 * Pick the base for a pre-push check without touching the network:
 * the current branch's `@{upstream}`, else `origin/HEAD`, `main`, `master`,
 * `origin/main`, `origin/master`. The current branch is never its own fallback,
 * so a first push of the default branch compares against its remote copy when
 * one exists. Returns `undefined` when no candidate resolves.
 */
export async function resolvePushBase(repositoryRoot: string): Promise<PushBase | undefined> {
  const upstreamFull = await tryGit(repositoryRoot, [
    "rev-parse",
    "--symbolic-full-name",
    "@{upstream}",
  ]);
  if (upstreamFull !== undefined && upstreamFull.startsWith("refs/")) {
    const upstreamShort =
      (await tryGit(repositoryRoot, ["rev-parse", "--abbrev-ref", "@{upstream}"])) ?? upstreamFull;
    const ref = await displayRef(repositoryRoot, upstreamFull, upstreamShort);
    if (ref !== undefined) {
      return { ref, source: "upstream" };
    }
  }

  const currentBranch = await tryGit(repositoryRoot, ["rev-parse", "--symbolic-full-name", "HEAD"]);

  const originHead = await tryGit(repositoryRoot, [
    "rev-parse",
    "--symbolic-full-name",
    "refs/remotes/origin/HEAD",
  ]);
  if (originHead !== undefined && originHead.startsWith("refs/remotes/")) {
    const ref = await displayRef(
      repositoryRoot,
      originHead,
      originHead.slice("refs/remotes/".length),
    );
    if (ref !== undefined) {
      return { ref, source: "default-branch" };
    }
  }

  for (const candidate of DEFAULT_BRANCH_REFS) {
    if (candidate.full === currentBranch) {
      continue;
    }
    const ref = await displayRef(repositoryRoot, candidate.full, candidate.short);
    if (ref !== undefined) {
      return { ref, source: "default-branch" };
    }
  }
  return undefined;
}

/** True when `relativePath` exists as a blob at `revision`. */
export async function revisionHasFile(
  repositoryRoot: string,
  revision: string,
  relativePath: string,
): Promise<boolean> {
  return (
    (await tryGit(repositoryRoot, ["cat-file", "-t", `${revision}:${relativePath}`])) === "blob"
  );
}
