## What changed and why

<!-- Describe the problem and the resulting behavior. -->

## Which component

<!-- Delete the rows that do not apply. -->

- [ ] ios
- [ ] server
- [ ] server/webapp
- [ ] mcp
- [ ] website

## How it was verified

<!-- Run affected checks from the repository root. Include runtime evidence for UI or integration changes. -->

| Scope | Command |
| --- | --- |
| TypeScript packages and design tokens | `just check` |
| iPhone app and extensions | `just ios-build` |
| Swift package and live API | `just ios-test` and `just ios-integration` |
| Isolated iPhone UI suite | `ios/scripts/run-uitest.sh` |
| Landing page | Check the sample budget on phone and desktop |

## DCO

I certify that commits in this PR are signed off (`git commit -s`)
per the Developer Certificate of Origin in CONTRIBUTING.md.
