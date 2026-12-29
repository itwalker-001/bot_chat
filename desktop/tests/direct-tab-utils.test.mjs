import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeRevealTabScrollLeft,
  computeStepScrollLeft,
  getTabOverflowState,
} from '../src/renderer/components/direct-tab-utils.ts'

test('getTabOverflowState detects left, right, and non-overflowing states', () => {
  assert.deepEqual(getTabOverflowState(0, 600, 580), {
    canScrollLeft: false,
    canScrollRight: false,
    isOverflowing: false,
  })
  assert.deepEqual(getTabOverflowState(0, 600, 900), {
    canScrollLeft: false,
    canScrollRight: true,
    isOverflowing: true,
  })
  assert.deepEqual(getTabOverflowState(120, 600, 900), {
    canScrollLeft: true,
    canScrollRight: true,
    isOverflowing: true,
  })
  assert.deepEqual(getTabOverflowState(300, 600, 900), {
    canScrollLeft: true,
    canScrollRight: false,
    isOverflowing: true,
  })
})

test('computeRevealTabScrollLeft brings clipped right or left active tab into view with margin', () => {
  // Tab clipped at right edge (600px viewport, tab spans 560..680 in 900px strip)
  assert.equal(computeRevealTabScrollLeft(0, 600, 900, 560, 120, 8), 88)
  // Already fully visible inside viewport
  assert.equal(computeRevealTabScrollLeft(88, 600, 900, 560, 120, 8), null)
  // Tab clipped at left edge
  assert.equal(computeRevealTabScrollLeft(200, 600, 900, 140, 110, 8), 132)
})

test('computeStepScrollLeft clamps scroll step within valid range', () => {
  assert.equal(computeStepScrollLeft(0, 400, 1000, 'right'), 260)
  assert.equal(computeStepScrollLeft(500, 400, 1000, 'right'), 600)
  assert.equal(computeStepScrollLeft(100, 400, 1000, 'left'), 0)
})
