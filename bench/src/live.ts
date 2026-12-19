import Anthropic from '@anthropic-ai/sdk';
import type { CreateMessage } from './agent';

/** Claude via the SDK's default credentials (`ant auth login` or ANTHROPIC_API_KEY). */
export function liveModel(client = new Anthropic()): CreateMessage {
  return (params) => client.beta.messages.create(params);
}
