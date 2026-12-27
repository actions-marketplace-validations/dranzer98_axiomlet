# Git hooks

Axiomlet stays local-first: hooks only invoke the CLI against your repository Git state. No network is required at evaluation time (installing the package still uses your package manager).

Pin a release (`axiomlet@1.0.1`) in CI and local tooling so everyone runs the same checker.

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
        additional_dependencies: ["axiomlet@1.0.1"]
```

Then:

```bash
pre-commit install
```

Bump the `additional_dependencies` pin when you upgrade.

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

Pin `rev` to a release newer than `v1.0.1`, or to a `main` commit whose `.pre-commit-hooks.yaml` uses `language: system`. Then:

```bash
pre-commit install
pre-commit install --hook-type pre-push   # only if you enabled axiomlet-pre-push
```

| Hook id | Default stage | Command |
| --- | --- | --- |
| `axiomlet` | pre-commit | `npx --no-install axiomlet check --staged` |
| `axiomlet-pre-push` | pre-push | `npx --no-install axiomlet check` |

## Simple Git hooks

Shell scripts under [`integrations/git-hooks/`](../integrations/git-hooks/):

```bash
# from your repository root (after installing axiomlet on PATH)
cp /path/to/axiomlet/integrations/git-hooks/pre-commit .git/hooks/pre-commit
cp /path/to/axiomlet/integrations/git-hooks/pre-push .git/hooks/pre-push
chmod +x .git/hooks/pre-commit .git/hooks/pre-push
```

## husky

With husky in a Node repo:

```bash
pnpm add -D axiomlet@1.0.1 husky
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
pnpm exec axiomlet check
```

Keep the same version pin as CI (`package.json` / lockfile).

## Tips

- Prefer `--staged` on pre-commit so only the index is checked.
- Use `--base <ref>` in CI, not in local commit hooks.
- Exit codes match the CLI: `0` clean, `1` error findings, `2` config/usage/execution error.
