# Git hooks

Axiomlet stays local-first: hooks only invoke the CLI against your repository Git state. No network is required at evaluation time (installing the package still uses your package manager).

Pin a release (`axiomlet@1.1.1`) in CI and local tooling so everyone runs the same checker.

## pre-commit framework

Define a local hook in `.pre-commit-config.yaml`. pre-commit installs Node.js and the pinned npm package into its own environment, so the repository needs no other setup:

```yaml
repos:
  - repo: local
    hooks:
      - id: axiomlet
        name: axiomlet check (staged)
        entry: axiomlet check --staged
        language: node
        language_version: "20.18.0"
        pass_filenames: false
        always_run: true
        stages: [pre-commit]
        additional_dependencies: ["axiomlet@1.1.1"]
```

Then:

```bash
pre-commit install
```

Bump the `additional_dependencies` pin when you upgrade. `stages: [pre-commit]` keeps the staged check out of push-time runs and needs pre-commit 3.2.0 or later.

For a push-time check, add a second local hook with `entry: axiomlet check --pre-push` and `stages: [pre-push]`, then run `pre-commit install --hook-type pre-push`. See [Push-time checks](#push-time-checks).

### Hooks from this repository

When the project already installs Axiomlet (for example as a devDependency), reference the hooks this repository exports in [`.pre-commit-hooks.yaml`](../.pre-commit-hooks.yaml). They run the installed CLI through `npx --no-install`, so your lockfile pins the version:

```yaml
repos:
  - repo: https://github.com/dranzer98/axiomlet
    rev: <tag or commit>
    hooks:
      - id: axiomlet
      # Optional push-time check:
      # - id: axiomlet-pre-push
```

Pin `rev` to `v1.1.0` or later; earlier tags install a hook that cannot find the CLI. The `axiomlet-pre-push` hook also needs Axiomlet 1.1.0 or later installed in the project, for `check --pre-push`. Then:

```bash
pre-commit install
pre-commit install --hook-type pre-push   # only if you enabled axiomlet-pre-push
```

| Hook id | Stage | Command |
| --- | --- | --- |
| `axiomlet` | pre-commit | `npx --no-install axiomlet check --staged` |
| `axiomlet-pre-push` | pre-push | `npx --no-install axiomlet check --pre-push` |

## Simple Git hooks

Shell scripts under [`integrations/git-hooks/`](../integrations/git-hooks/):

```bash
# from your repository root (after installing axiomlet on PATH)
cp /path/to/axiomlet/integrations/git-hooks/pre-commit .git/hooks/pre-commit
cp /path/to/axiomlet/integrations/git-hooks/pre-push .git/hooks/pre-push
chmod +x .git/hooks/pre-commit .git/hooks/pre-push
```

The `pre-push` script runs `axiomlet check --pre-push`. It skips branch deletions and pushes that leave out the checked-out commit, because Axiomlet checks `HEAD`.

## husky

With husky in a Node repo:

```bash
pnpm add -D axiomlet@1.1.1 husky
pnpm exec husky init
```

`.husky/pre-commit`:

```bash
#!/usr/bin/env sh
pnpm exec axiomlet check --staged
```

`.husky/pre-push`:

```bash
#!/usr/bin/env sh
pnpm exec axiomlet check --pre-push
```

Keep the same version pin as CI (`package.json` / lockfile).

## Push-time checks

`axiomlet check --pre-push` checks the commits on `HEAD` that the push would send. It picks the base without fetching:

1. The current branch's upstream (`@{upstream}`), so only commits the remote does not have yet are checked.
2. When no upstream is set (a new branch or a first push), the default branch: the first of `origin/HEAD`, `main`, `master`, `origin/main`, `origin/master` that exists and is not the current branch. A new branch is checked against everything it adds on top of the default branch.
3. When none of those exist, for example the first push of a brand-new repository, the check prints `No push base found` and exits `0`.

The range is `<base>...HEAD`, so uncommitted edits stay out of it. Policy comes from the base, like `--base`. When the base has no root `.axiomlet.yml` (the branch that introduces Axiomlet), policy comes from `HEAD` and the output says so. The preamble names the base it chose, for example `Push base: origin/feature (upstream)`.

The base reflects your last fetch. Run `git fetch` first when you want the newest remote state.

## Tips

- Prefer `--staged` on pre-commit so only the index is checked.
- Prefer `--pre-push` on pre-push so only unpushed commits are checked.
- Use `--base <ref>` in CI.
- Exit codes match the CLI: `0` clean, `1` error findings, `2` config/usage/execution error.
