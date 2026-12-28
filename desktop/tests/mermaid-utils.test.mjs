import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extractLanguageFromClassName,
  getMermaidDiagramLabel,
  isMermaidCodeBlock,
  normalizeMermaidSvgForImage,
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

test('normalizes rendered SVG with xmlns for lightbox image preview', () => {
  const withoutXmlns = '<svg id="m1" viewBox="0 0 100 100"><g /></svg>'
  assert.match(normalizeMermaidSvgForImage(withoutXmlns), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)

  const withXmlns = '<svg xmlns="http://www.w3.org/2000/svg" id="m2"></svg>'
  assert.equal(normalizeMermaidSvgForImage(withXmlns), withXmlns)
})
