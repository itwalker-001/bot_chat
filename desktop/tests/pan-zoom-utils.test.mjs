import test from 'node:test'
import assert from 'node:assert/strict'
import { computeFitDimensions, computeScaledDimensions } from '../src/renderer/components/pan-zoom-utils.ts'

test('computeFitDimensions fits oversized diagrams without upscaling small images', () => {
  // Wide ER diagram (2800x1200) inside 1400x800 viewport -> scaled down by 0.5
  assert.deepEqual(
    computeFitDimensions({ w: 2800, h: 1200 }, { w: 1400, h: 800 }),
    { w: 1400, h: 600 },
  )

  // Small image (400x300) inside 1400x800 viewport -> kept at natural 1:1 size
  assert.deepEqual(
    computeFitDimensions({ w: 400, h: 300 }, { w: 1400, h: 800 }),
    { w: 400, h: 300 },
  )

  assert.equal(computeFitDimensions(null, { w: 1400, h: 800 }), null)
  assert.equal(computeFitDimensions({ w: 0, h: 100 }, { w: 1400, h: 800 }), null)
})

test('computeScaledDimensions produces crisp layout dimensions for vector zoom', () => {
  const base = computeFitDimensions({ w: 2800, h: 1200 }, { w: 1400, h: 800 })
  assert.deepEqual(computeScaledDimensions(base, 2.5), { w: 3500, h: 1500 })
  assert.deepEqual(computeScaledDimensions(base, 0.25), { w: 350, h: 150 })
  assert.equal(computeScaledDimensions(null, 2), null)
})
