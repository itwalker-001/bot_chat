import type { Person } from '../../shared/types'

/** Group runtime configuration is Bot-level and independent of direct-chat session overrides. */
export function resolveGroupRouteModel(bot: Person): Pick<Person, 'engine' | 'model' | 'thinkingLevel'> {
  return { engine: bot.engine ?? 'pi', model: bot.model, thinkingLevel: bot.thinkingLevel }
}
