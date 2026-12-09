import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  extractMentionedSkillNames,
  resolveMentionedSkills,
  formatSkillMentionPromptHint,
} from '../src/main/router/skill-mention.ts'

test('extractMentionedSkillNames extracts English/Chinese colon and deduplicates case-insensitively', () => {
  const names = extractMentionedSkillNames(
    '@开发 请使用 @skill:git-release-push 和 @Skill：find-skills，再顺便 @skill:GIT-RELEASE-PUSH，不要匹配 foo@skill:bar',
  )
  assert.deepEqual(names, ['git-release-push', 'find-skills'])
})

test('resolveMentionedSkills scopes strictly to target Bot installed skills and maps remote paths', () => {
  const localDir = path.join('/tmp', 'bot-chat', 'bots', 'bot-dev', 'skills')
  const devSkills = [
    {
      name: 'git-release-push',
      description: 'Commit, bump version, tag and push',
      path: path.join(localDir, 'git-release-push', 'SKILL.md'),
    },
    {
      name: 'find-skills',
      description: 'Discover skills',
      path: path.join(localDir, 'find-skills', 'SKILL.md'),
    },
  ]

  const resolved = resolveMentionedSkills({
    userText: '@开发 @skill:git-release-push @skill:other-bot-skill 推送到 origin',
    installedSkills: devSkills,
    localSkillsDir: localDir,
    promptSkillsDir: '~/.bot_chat_remote/bots/bot-dev/skills',
  })

  assert.equal(resolved.matched.length, 1)
  assert.equal(resolved.matched[0].name, 'git-release-push')
  assert.equal(
    resolved.matched[0].promptPath,
    '~/.bot_chat_remote/bots/bot-dev/skills/git-release-push/SKILL.md',
  )
  assert.deepEqual(resolved.unmatched, ['other-bot-skill'])

  const hint = formatSkillMentionPromptHint(resolved, '~/.bot_chat_remote/bots/bot-dev/skills')
  assert.match(hint, /本轮显式指定专属技能/)
  assert.match(hint, /git-release-push/)
  assert.match(hint, /~\/\.bot_chat_remote\/bots\/bot-dev\/skills\/git-release-push\/SKILL\.md/)
  assert.match(hint, /other-bot-skill/)
  assert.match(hint, /严禁读取或借用全局技能目录或其他 Bot 的技能目录/)
})

test('resolveMentionedSkills returns empty when no @skill mention is present', () => {
  const resolved = resolveMentionedSkills({
    userText: '普通消息，只提到了 @开发 和 @主机:测试机',
    installedSkills: [
      { name: 'find-skills', description: '', path: '/skills/find-skills/SKILL.md' },
    ],
    localSkillsDir: '/skills',
    promptSkillsDir: '/skills',
  })
  assert.deepEqual(resolved, { matched: [], unmatched: [] })
  assert.equal(formatSkillMentionPromptHint(resolved, '/skills'), '')
})
