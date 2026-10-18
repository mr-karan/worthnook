## What changed and why

<!-- Describe the problem and the resulting behavior. -->

## Which component

<!-- Delete the rows that do not apply. -->

- [ ] ios
- [ ] server
- [ ] server/webapp
- [ ] cli
- [ ] mcp
- [ ] website

## How it was verified

<!-- Run affected checks from the repository root. Include runtime evidence for UI or integration changes. -->

| Scope | Command |
| --- | --- |
| TypeScript packages and design tokens | `just check` |
| iPhone app and extensions | `just ios-build` |
| Swift package and iPhone UI | `just ios-test` |
| Isolated iPhone UI suite | `just ios-uitest` |
| Public site and docs | `just docs-build` |

## DCO

I certify that commits in this PR are signed off (`git commit -s`)
per the Developer Certificate of Origin in CONTRIBUTING.md.
