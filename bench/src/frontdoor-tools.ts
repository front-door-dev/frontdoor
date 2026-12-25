import type { FrontdoorManifest } from '@front-door/core';
import type { AgentTool } from './agent';

/**
 * Every manifest action as a Claude tool, declared once for the whole run.
 * A stable tool list keeps the prompt cache warm; availability per page is
 * enforced at call time by the page itself.
 */
export function toolsFromManifest(manifest: FrontdoorManifest): AgentTool[] {
  const tools: AgentTool[] = manifest.actions.map((a) => ({
    name: a.name,
    description:
      a.description +
      // No per-route note: a call on the wrong page returns the tools that are available.
      (a.guardrails.confirm ? ' A human must approve this action before it runs.' : ''),
    input_schema: a.inputSchema as AgentTool['input_schema'],
  }));
  tools.push({
    name: 'frontdoor_state',
    description: 'Current page: route, available tools, headings, messages, list items with their keys, disabled tools and form errors.',
    input_schema: { type: 'object', properties: {} },
  });
  tools.push({
    name: 'frontdoor_read',
    description: 'Read the page main content as compact text (headings, paragraphs, tables, policies, reviews). Pass section to read one heading.',
    input_schema: {
      type: 'object',
      properties: {
        section: { type: 'string' },
      },
    },
  });
  return tools;
}
