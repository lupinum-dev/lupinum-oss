---
title: Lazy maintenance. Real security.
description: "The standard behind Lupinum libraries: a handbook, repository starters, a read-only audit and a thin agent skill."
install: pnpm audit:repos lupinum-dev/<repository>
links:
  - label: Read the handbook
    href: $docs.overview
  - label: View on GitHub
    href: https://github.com/lupinum-dev/lupinum-oss
features:
  - icon: lucide:rocket
    title: Two-click releases
    description: Merge the Version packages pull request, approve the publish. Changesets and CI do the rest.
    href: $docs.releasing
  - icon: lucide:shield-check
    title: No tokens to steal
    description: npm trusted publishing with provenance, from a protected environment, without installing anything.
    href: $docs.security
  - icon: lucide:timer
    title: Quarantined dependencies
    description: New versions wait 24 hours and install scripts need an allowlist. Built into pnpm and Renovate.
    href: $docs.dependencies
  - icon: lucide:scissors
    title: Lean by rule
    description: A check exists only if it guards user-facing behavior or a real attack path. The audit flags the rest.
    href: $docs.adding-tooling
---
