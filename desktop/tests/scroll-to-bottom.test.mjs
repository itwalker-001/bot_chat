import assert from 'node:assert/strict'
import {
  beginJumpToBottom,
  createInitialScrollToBottomState,
  evaluateScrollToBottom,
} from '../src/renderer/store/scroll-to-bottom.ts'

// Viewport: clientHeight = 600, scrollHeight = 2000 -> bottom scrollTop = 1400
const scrollHeight = 2000
const clientHeight = 600

// 1. At bottom -> hidden
let state = createInitialScrollToBottomState()
state = evaluateScrollToBottom(state, { scrollTop: 1400, scrollHeight, clientHeight, timestamp: 1000 })
assert.equal(state.visible, false)

// 2. Small slow upward scroll (distance = 100 < 120) -> still hidden
state = evaluateScrollToBottom(state, { scrollTop: 1300, scrollHeight, clientHeight, timestamp: 1500 })
assert.equal(state.visible, false)

// 3. Fast upward scroll past fast-scroll threshold (distance = 160 >= 120, velocity high) -> visible immediately
state = evaluateScrollToBottom(state, { scrollTop: 1240, scrollHeight, clientHeight, timestamp: 1520 })
assert.equal(state.visible, true)

// 4. Scrolling back near bottom (distance = 50 <= 80) -> hidden
state = evaluateScrollToBottom(state, { scrollTop: 1350, scrollHeight, clientHeight, timestamp: 1700 })
assert.equal(state.visible, false)

// 5. Slow scroll far away from bottom (distance = 260 >= 240) -> visible
state = evaluateScrollToBottom(state, { scrollTop: 1140, scrollHeight, clientHeight, timestamp: 5000 })
assert.equal(state.visible, true)

// 6. Click jump-to-bottom -> immediately hides and stays hidden while scrolling down
state = beginJumpToBottom(state)
assert.equal(state.visible, false)
assert.equal(state.jumping, true)

state = evaluateScrollToBottom(state, { scrollTop: 1250, scrollHeight, clientHeight, timestamp: 5050 })
assert.equal(state.visible, false)
assert.equal(state.jumping, true)

// 7. Reaches bottom -> jumping cleared
state = evaluateScrollToBottom(state, { scrollTop: 1400, scrollHeight, clientHeight, timestamp: 5150 })
assert.equal(state.visible, false)
assert.equal(state.jumping, false)

// 8. Interrupting jump-to-bottom by scrolling upward re-shows button when far enough
state = evaluateScrollToBottom(state, { scrollTop: 1000, scrollHeight, clientHeight, timestamp: 6000 })
assert.equal(state.visible, true)
state = beginJumpToBottom(state)
state = evaluateScrollToBottom(state, { scrollTop: 900, scrollHeight, clientHeight, timestamp: 6040 })
assert.equal(state.visible, true)
assert.equal(state.jumping, false)

console.log('scroll-to-bottom tests passed')
