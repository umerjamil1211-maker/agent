import { Command } from '@langchain/langgraph';
import type { buildMainAgent, ReviewDecision } from './main.js';
import type { ResearchSeed } from './contracts.js';

/** Caller must hold the durable per-run lock across inspection and invocation. */
export async function advanceMainAgent(
  agent: ReturnType<typeof buildMainAgent>,
  input: { eventId: string; seed: ResearchSeed },
  decision?: ReviewDecision,
) {
  const config = { configurable: { thread_id: `main:${input.eventId}` } };
  const saved = await agent.getState(config);
  if (!saved.createdAt) {
    if (decision) throw new Error('Cannot review a workflow that has not started');
    return agent.invoke(input, config);
  }
  // A completed thread must never receive fresh START input or a resume command.
  if (!saved.next.length) return saved.values;
  const interrupted = saved.tasks.some((task) => task.interrupts?.length);
  if (interrupted) {
    if (!decision) return saved.values;
    return agent.invoke(new Command({ resume: decision }), config);
  }
  // Recover unfinished nodes, including a send that failed after consuming review.
  return agent.invoke(null, config);
}
