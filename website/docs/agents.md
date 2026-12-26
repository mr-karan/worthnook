# Connect an agent

Claude Code, Codex and other agents can read your budget and, if you allow it, change it. If you have no server yet, [one prompt](self-hosting.md) installs it and connects your agent.

1. In **Settings**, open **Agents** and choose **Add agent**.
2. Name it and choose its access. Start with **Read-only**.
3. Choose **Create token**, then copy the command for your agent. The token is shown once.

[![A purchase logged by an agent appears in Activity](https://worthnook.app/media/agent.webp)](https://worthnook.app/media/agent.mp4)

| The agent can | Read-only | Full access |
| --- | --- | --- |
| Read balances, bills, goals and reports | Yes | Yes |
| Compare plans and send you a link to review | Yes | Yes |
| Log purchases, move money and edit accounts | No | Yes |
| Change logins, invite people or make tokens | No | No |

Keep a review link private, because it contains the amounts. Nothing changes until you apply a plan.

## Ask it something

- "What can I still spend on groceries?"
- "Log ₹340 at Swiggy on the HDFC card yesterday."
- "My salary came in. Plan payday."

## Undo a change

Worthnook keeps a history of every change, with who made it. Ask your agent:

- "Show me what you'd change first."
- "What changed in my budget today?"
- "Undo that."

Undo works even after deleting an account. If something newer touched the same data, undo that first. Deleted entries stay in the history.

## Stop an agent

In **Settings**, open **Agents**. **Pause** blocks the token until you resume it. **Revoke** ends it for good.

The [MCP guide](https://github.com/mr-karan/worthnook/blob/main/server/MCP.md) lists the endpoints and skills. Scripts can use the [HTTP API](https://github.com/mr-karan/worthnook/blob/main/server/README.md).
