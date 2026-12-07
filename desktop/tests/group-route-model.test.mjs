import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveGroupRouteModel } from '../src/main/router/group-route-model.ts'

test('group configuration uses the Bot model, independent of private session overrides', () => {
  const bot = { id: 'dev', engine: 'pi', model: 'magpie:micu/gpt-6-sol', thinkingLevel: 'high' }
  assert.deepEqual(resolveGroupRouteModel(bot), {
    engine: 'pi', model: 'magpie:micu/gpt-6-sol', thinkingLevel: 'high',
  })
})
