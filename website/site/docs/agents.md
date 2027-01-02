# Connect an agent

Claude Code, Codex and other MCP agents can read your budget and, if you allow it, make changes. If you have no server yet, [one prompt](self-hosting.md) installs Worthnook and connects your agent.

1. Open **Settings > Agents** and choose **Add agent**.
2. Name it and pick its access (start with **Read-only**).
3. Choose **Create token**, then copy the setup command for your agent. The token is shown once.

> Never paste a token or password into chat.

[![A purchase logged by an agent appears in Activity](https://worthnook.app/media/agent.webp)](https://worthnook.app/media/agent.mp4)

| The agent can | Read-only | Add expenses | Full access |
| --- | --- | --- | --- |
| Read balances, bills, goals and reports | Yes | No | Yes |
| Compare plans and send you a link to review | Yes | No | Yes |
| Log a purchase | No | Yes | Yes |
| Move money and edit accounts | No | No | Yes |
| Change logins, invite people or make tokens | No | No | No |

Keep review links private, because they contain amounts. Nothing changes until you apply a plan.

## Let an agent only add expenses

**Add expenses** fits an agent you message from your phone. Give each person's agent its own token, choosing who it acts for, which accounts it may use, and the largest single expense.

- It sees only the names of those accounts, your spending categories and your tags (never balances or other transactions).
- It can undo expenses it added in the last 7 days, and makes up to 30 tries a day.
- If a matching amount is already logged within a day, it must ask you first (which reveals that an amount was logged and on which day).
- Purchases it adds show its name under **Details**. To reverse all of them at once, choose **Undo everything it added** in **Settings > Agents** (expenses edited by someone since stay).

## Ask it something

- "What can I still spend on groceries?"
- "Log ₹340 at Swiggy on the HDFC card yesterday."
- "My salary came in. Plan payday."

## Undo a change

Worthnook records every change and who made it. Check **Activity > History**, or ask your agent:

- "Show me what you'd change first."
- "What changed in my budget today?"
- "Undo that."

Undo works even after deleting an account; deleted entries stay in the history. If a newer change touched the same data, undo that first.

## Stop an agent

Open **Settings > Agents**. **Pause** blocks the token until you resume it. **Revoke** ends it for good.

See the [MCP guide](https://github.com/worthnook/worthnook/blob/main/server/MCP.md) for endpoints, CLI setup and skills, or the [HTTP API guide](https://github.com/worthnook/worthnook/blob/main/server/README.md) for scripts.
