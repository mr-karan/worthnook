import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CodeBlock, Pre } from 'fumadocs-ui/components/codeblock';

/** The agent-setup prompt, read from website/agent-setup/prompt.md at build time. */
export function AgentPrompt() {
  const prompt = readFileSync(join(process.cwd(), 'agent-setup', 'prompt.md'), 'utf8');
  return (
    <CodeBlock title="prompt.md">
      <Pre>{prompt}</Pre>
    </CodeBlock>
  );
}
