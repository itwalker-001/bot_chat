import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extractLanguageFromClassName,
  getMermaidDiagramLabel,
  isMermaidCodeBlock,
  normalizeMermaidSvgForImage,
  resolveMermaidRenderConfig,
} from '../src/renderer/components/mermaid-utils.ts'

test('detects mermaid blocks by explicit language or erDiagram/flowchart header', () => {
  assert.equal(extractLanguageFromClassName('language-mermaid'), 'mermaid')
  assert.equal(extractLanguageFromClassName('hljs language-mmd'), 'mmd')
  assert.equal(extractLanguageFromClassName(undefined), '')

  assert.equal(isMermaidCodeBlock('mermaid', 'erDiagram\n  A ||--o{ B : has'), true)
  assert.equal(isMermaidCodeBlock('mmd', 'flowchart TD\n  A --> B'), true)

  // Unlabeled fenced code block starting with erDiagram (like LLM output without language tag)
  const erCode = `erDiagram
    platform_auth_user {
        uuid id PK
        varchar username UK
    }`
  assert.equal(isMermaidCodeBlock('', erCode), true)
  assert.equal(isMermaidCodeBlock('text', erCode), true)
  assert.equal(getMermaidDiagramLabel(erCode), 'ER 图')

  // Frontmatter and comments before diagram type
  const withFrontmatter = `---
title: Auth Schema
---
%% comment
sequenceDiagram
  Alice->>Bob: Hi`
  assert.equal(isMermaidCodeBlock('', withFrontmatter), true)
  assert.equal(getMermaidDiagramLabel(withFrontmatter), '时序图')

  // Non-mermaid languages must NOT be hijacked
  assert.equal(isMermaidCodeBlock('typescript', 'erDiagram\n  const x = 1'), false)
  assert.equal(isMermaidCodeBlock('sql', 'SELECT * FROM platform_auth_user;'), false)
  assert.equal(isMermaidCodeBlock('', 'const x = 1;\nconsole.log(x);'), false)
})

test('normalizes rendered SVG with xmlns, opaque background, padding, and explicit pixel dimensions', () => {
  const mermaidSvg = '<svg id="m1" width="100%" style="max-width: 1200px;" viewBox="0 0 1200 600"><g /></svg>'
  const lightOut = normalizeMermaidSvgForImage(mermaidSvg, { background: '#ffffff', padding: 24 })
  assert.match(lightOut, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(lightOut, /viewBox="-24 -24 1248 648"/)
  assert.match(lightOut, /width="1248"/)
  assert.match(lightOut, /height="648"/)
  assert.match(lightOut, /<rect x="-24" y="-24" width="1248" height="648" rx="12" fill="#ffffff" \/>/)
  assert.doesNotMatch(lightOut, /max-width/)

  const darkOut = normalizeMermaidSvgForImage(
    '<svg xmlns="http://www.w3.org/2000/svg" id="m2"></svg>',
    { background: '#141820' },
  )
  assert.match(darkOut, /<rect width="100%" height="100%" fill="#141820" \/>/)
})

test('resolves built-in mermaid default/dark theme config', () => {
  const lightCfg = resolveMermaidRenderConfig('light')
  assert.equal(lightCfg.theme, 'default')
  assert.equal(lightCfg.background, '#ffffff')

  const darkCfg = resolveMermaidRenderConfig('dark')
  assert.equal(darkCfg.theme, 'dark')
  assert.equal(darkCfg.background, '#141820')
})
