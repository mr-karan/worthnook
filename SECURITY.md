# Security policy

Report vulnerabilities through a
[private GitHub security advisory](https://github.com/mr-karan/worthnook/security/advisories/new).
Do not publish exploit details before a fix is available or test another
operator's deployment without permission.

Include the affected component, release or commit, a minimal reproduction, and
the observed impact. Disclosure is coordinated with the reporter.

## Components

This policy covers the server, browser client, native iPhone app,
CLI, MCP adapter, and website.
Clients can hold credentials or evidence and need the same care.

## Supported versions

Security fixes target the latest release. Development on `main` is best effort;
there is no scheduled backport process for older releases.

## Scope

Report authentication bypass, secret exposure, unauthorised ledger writes,
financial integrity failures, and ways to bypass reviewed financial actions.
Report leaks of captured financial messages and unsafe handling of model
requests when they cross the server's documented boundary.

Worthnook is a single-household service. Each person has a username and password.
Every user can see all household data. API keys belong to users and grant
ledger-wide access within their read or write scopes. A write key is trusted
like its owner. Possession of a valid key is not an authentication bypass.
The MCP adapter separately prevents an assistant from giving a human verdict.

Operator-caused denial of service, deliberately open configuration, missing
built-in TLS, and dependency flaws already fixed in a current release are
outside this policy. A violation of a promised action-identity or approval
boundary remains reportable.

## Deployment

Use the [operator security guide](website/content/docs/security.mdx) for network
exposure, API keys, model providers, and backup permissions. The
[server guide](server/README.md#authentication) describes which HTTP paths are
public. This policy does not replace those deployment instructions.
