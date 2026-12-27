# Example pack: `typescript-strict`

Reusable local policy pack for TypeScript application trees.

## Use from a repository

```yaml
version: 1

packs:
  - ./path/to/typescript-strict
  # or copy this directory into your repo, e.g. ./packs/typescript-strict

rules:
  # A repository entry replaces the pack's entry for the same rule id,
  # so repeat the options you want to keep.
  naming-conventions:
    severity: error
    options:
      rules:
        - paths:
            - "src/**/*.ts"
          style: kebab-case
```

Packs load from the filesystem only (relative paths, directories with `axiomlet.pack.yml`, or locally installed package names). Evaluation never fetches packs from the network.

See [docs/packs.md](../../../docs/packs.md).
