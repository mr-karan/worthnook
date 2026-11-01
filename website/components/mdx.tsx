import defaultMdxComponents from 'fumadocs-ui/mdx';
import { Accordion, Accordions } from 'fumadocs-ui/components/accordion';
import { Step, Steps } from 'fumadocs-ui/components/steps';
import { Tab, Tabs } from 'fumadocs-ui/components/tabs';
import type { MDXComponents } from 'mdx/types';
import { AgentPrompt } from '@/components/agent-prompt';
import { Screenshot } from '@/components/screenshot';
import { AssistantScene } from '@/components/assistant-scene/assistant-scene';
import { RolloverScene } from '@/components/rollover-scene/rollover-scene';
import { StatementScene } from '@/components/statement-scene/statement-scene';

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    Accordion,
    Accordions,
    Step,
    Steps,
    Tab,
    Tabs,
    Screenshot,
    AgentPrompt,
    AssistantScene,
    RolloverScene,
    StatementScene,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
