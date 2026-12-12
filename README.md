# theme-ci

The Liquid-only checks every tenant theme repo runs (Brainz `spec-theme-pipeline` § Liquid only). This folder is
the content of a small **public** repo (proposed: `theme-ci`, owned by the tenant-store org) that tenant theme repos
call at a tag; it holds no secrets and nothing tenant-specific. Until that repo exists it lives here, and the
tests in `packages/theme-pipeline/test/theme-ci.test.ts` run the checker over the base theme and over one bad
theme per rule.

```yaml
# <tenant>-theme/.github/workflows/theme-ci.yml (templates/theme-repo fills this in)
jobs:
  liquid-only:
    uses: <owner>/theme-ci/.github/workflows/liquid-only.yml@v2
    with:
      ci-repository: <owner>/theme-ci
      ci-ref: v2
      theme-check: false   # the theme repo's own lint job runs Theme Check, failing only on new offences
```

- `scripts/theme-checks.mjs`: no external JS (the platform's `/collect` host may be allowed with `allow-hosts`),
  no CDN CSS, no build config (except `.github/` and the repo's lint and test tooling in `.funneled/dev/`), the JS budget (30 KB per file, 160 KB per page, gzipped), sized images, stable
  asset names. Plain Node, no dependencies: `node scripts/theme-checks.mjs <theme root> [--json]`.
- `scripts/theme-check.mjs`: Shopify's Theme Check (`@shopify/theme-check-node`, installed by the workflow into a
  scratch directory, since a theme repo holds no `package.json`).

A change here ships as a new tag; theme repos move to it in a base-theme upgrade PR. **v2** (the build conventions,
Brainz `decision-operator-build-conventions`) allows `.funneled/dev/` and adds the `theme-check` input; the theme repo
template and onboarding (`DEFAULT_CI`) call `funneled/basetheme@v2`, so that tag must exist before they deploy.
