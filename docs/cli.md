# CLI reference

```bash
axiomlet <command> [options]
```

## Commands

### `axiomlet init`

Scaffold a starter `.axiomlet.yml` at the Git repository root (or current working directory if not inside a Git repo).

| Option | Description |
| --- | --- |
| `--force` | Overwrite an existing `.axiomlet.yml` |
| `--no-detect` | Write the generic starter without scanning the repository |

Exit `2` if the file already exists and `--force` was not passed.

`init` scans the repository tree and writes a starter tailored to what it finds. The scan is deterministic and offline. It reads directory and file names only, descends at most 8 levels, stops after 20,000 files, and skips symlinks, dot folders, dependency and build folders (`node_modules`, `vendor`, `dist`, `build`, `target`, `coverage`, and similar), and plain names listed in the root `.gitignore`. Example, fixture, docs, and test folders count for test pairing only.

High-confidence signals become active rules. Each rule carries a one-line comment explaining why it is there:

| Signal | Generated rule |
| --- | --- |
| Sources under `src/`, `lib/`, `app/`, `packages/*/src`, or `apps/*/src` with tests in `tests/`, `test/`, `__tests__/`, or next to the source (`*.test.*`, `*.spec.*`) | `required-tests` mapping with `mode: exists-and-changed`, one per file extension |
| Python sources with `test_*.py` or `*_test.py` tests | `required-tests` mapping for the package root that pairs the most files |
| Go `*_test.go` files next to sources | `required-tests` mapping `**/*.go` to `**/*_test.go` |
| `*.up.sql` files with matching `*.down.sql` files | `required-migrations` mapping from each up migration to its down migration |
| `db/migrate/*.rb` with `db/schema.rb` or `db/structure.sql` | `required-migrations` mapping to the schema file |
| `prisma/schema.prisma` with `prisma/migrations/*/migration.sql` | `required-migrations` mapping from new migrations to the schema |
| Folders named `generated` or `__generated__` | `protected-paths` at `warning` |

A mapping becomes active only when at least one existing source file already has its test at the mapped path. Colocated tests also match the source glob, so `init` adds a `required-tests` suppression for the test files themselves. Type declarations, Python `__init__.py` files, and generated folders under a mapped source root get the same treatment.

Lower-confidence signals go in as commented YAML with an explanation, ready to review and uncomment:

- Layer folders such as `domain`, `application`, `infra`, `api`, or `ui` under one parent: `architecture-boundaries` with inner layers listed first.
- Alembic, Django, Prisma schema-to-migration coupling, and other `migrations/` folders: `generated-files` groups that require a migration when schema inputs change.
- Test files whose paths follow a different layout than the sources: a `required-tests` mapping to adjust.

With only commented suggestions, the file sets `rules: {}`. For an unrecognized layout, `init` writes the generic starter, the same file `--no-detect` writes.

### `axiomlet check`

Load config, detect Git changes, analyze, evaluate enabled rules, apply suppressions and optional baseline filters, and print findings.

| Option | Description |
| --- | --- |
| `--staged` | Use staged changes only. Policy, packs, plugins, and baselines are read from the index, so stage `.axiomlet.yml` and any baseline file first |
| `--base <ref>` | Compare committed changes on `HEAD` against the merge base with `<ref>` (`<ref>...HEAD`); uncommitted edits stay out of the change set. Mutually exclusive with `--staged`. Diffs enable rename (`-M`) and copy (`-C`) detection. Policy, in-repo packs, plugins, and baselines are loaded from this ref unless `--policy-ref` or `--config` overrides the root policy file. |
| `--pre-push` | Check the commits a push would send: `--base` set to the current branch's `@{upstream}`, or, when no upstream is set, the first of `origin/HEAD`, `main`, `master`, `origin/main`, `origin/master` that exists and is not the current branch. Offline; it never fetches. When no base exists (for example the first push of a new repository), the check prints a note and exits `0`. When the chosen base has no root `.axiomlet.yml`, policy comes from `HEAD` and the preamble says so. Mutually exclusive with `--staged` and `--base`. |
| `--policy-ref <ref>` | Load root and nested `.axiomlet.yml` from this Git revision. Default for `--base` is the `--base` ref. In-repo packs, plugins, and baselines follow the same revision. |
| `--allow-package-extensions` | On `--staged` / `--base`, allow package-name packs and plugins from local `node_modules`. Default is fail closed. |
| `--config <path>` | Load the root policy file from this path. Working-tree checks read the named file from disk. `--staged` and `--base` load an in-repo `--config` file from the trusted snapshot (index, `--base` ref, or `--policy-ref`) and fail closed if it is missing. A path outside the repository still reads from disk. Nested configs still follow `--policy-ref` / `--base` when those are set. |
| `--format human\|json\|sarif\|annotations\|markdown` | Output format (default: `human`) |
| `--severity <level>` | Minimum severity to report: `error`, `warning`, or `info` (default: `info`) |
| `--baseline [path]` | Exclude findings listed in a baseline file (default / config path when omitted) |
| `--profile <name>` | Enable a named config profile (repeatable; comma-separated names allowed). See [configuration.md](./configuration.md) |
| `--no-baseline` | Ignore configured and CLI baseline paths |
| `--update-baseline [path]` | Rewrite the baseline from current findings (after suppressions), then apply it |

Without `--staged`, `--base`, or `--pre-push`, Axiomlet compares the working tree against `HEAD`: staged and unstaged edits plus untracked files that `.gitignore` does not exclude.

**Exit codes**

| Code | Meaning |
| --- | --- |
| `0` | Success / no error-severity findings after severity, suppression, and baseline filters |
| `1` | Error-severity policy violations |
| `2` | Configuration, usage, or execution error |

JSON mode (`--format json`) writes a single JSON document to stdout (no human preamble). SARIF mode (`--format sarif`) writes a SARIF 2.1.0 document for GitHub code scanning. Annotations mode (`--format annotations`) writes GitHub Actions workflow commands for inline PR annotations. Markdown mode (`--format markdown`) writes a job-summary-friendly Markdown report. Errors still go to stderr with exit `2`. Format details: [reporting.md](./reporting.md). Suppressions and baselines: [adoption.md](./adoption.md).

Analyzer diagnostics (parse/read failures) are included in human, JSON, SARIF, annotations, and markdown output. Error-severity diagnostics cause exit `1`.

### `axiomlet architecture`

Report the change-set import graph: edges, cycles touching changed files, optional layer/package group membership from enabled `architecture-boundaries` / `package-boundaries` config, and analyzer diagnostics. Does not evaluate policy violations (exit `0` unless config/Git/analysis fails with `2`).

| Option | Description |
| --- | --- |
| `--staged` / `--base <ref>` | Same change selection as `check` |
| `--format human\|json` | Output format (default: `human`). SARIF is not supported. |

### `axiomlet baseline update`

Write a baseline snapshot of current findings (after suppressions).

| Option | Description |
| --- | --- |
| `--staged` / `--base <ref>` | Same change selection as `check` |
| `--output <path>` | Baseline output path (default: config `baseline` or `.axiomlet-baseline.json`) |
| `--severity <level>` | Minimum severity included in the snapshot |

Equivalent to `axiomlet check --update-baseline` for the write step; exits `0` when the baseline file is written successfully.

### `axiomlet rules`

List builtin rules with id, default severity, and description.

### `axiomlet help` / `axiomlet --help` / `-h`

Show usage.

### `axiomlet version` / `axiomlet --version` / `-V`

Show package name and version (from `package.json`).

## Examples

```bash
axiomlet init
axiomlet check
axiomlet check --staged
axiomlet check --base main
axiomlet check --base origin/main --policy-ref HEAD
axiomlet check --base origin/main --config policy.yml
axiomlet check --base origin/main --config /trusted/.axiomlet.yml
axiomlet check --format json --severity warning
axiomlet check --format sarif
axiomlet architecture
axiomlet architecture --format json --base main
axiomlet check --baseline
axiomlet check --update-baseline
axiomlet baseline update --output .axiomlet-baseline.json
axiomlet rules
```
