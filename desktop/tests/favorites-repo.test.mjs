import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTs } from './helpers/load-ts.mjs'

const { toggleFavorite, listFavorites, removeFavorite } = loadTs(
  '../src/main/storage/host-store/favorites-repo.ts',
)

function createMockDb() {
  const rows = new Map()
  return {
    prepare(sql) {
      if (sql.includes('SELECT * FROM favorite_messages')) {
        return {
          all: () => Array.from(rows.values()).sort((a, b) => b.created_at - a.created_at),
        }
      }
      if (sql.includes('SELECT id FROM favorite_messages WHERE message_id = ?')) {
        return {
          get: (msgId) => {
            for (const r of rows.values()) {
              if (r.message_id === msgId) return { id: r.id }
            }
            return undefined
          },
        }
      }
      if (sql.includes('DELETE FROM favorite_messages WHERE id = ?')) {
        return {
          run: (id) => { rows.delete(id) },
        }
      }
      if (sql.includes('INSERT INTO favorite_messages')) {
        return {
          run: (id, project_id, bot_id, conversation_id, tab_id, message_id, sender, sender_name, text, attachments_json, created_at) => {
            rows.set(id, {
              id, project_id, bot_id, conversation_id, tab_id, message_id,
              sender, sender_name, text, attachments_json, created_at,
            })
          },
        }
      }
      throw new Error(`Unexpected SQL: ${sql}`)
    },
  }
}

test('toggleFavorite inserts, strips inline dataUrl previews, toggles off, and removeFavorite deletes', () => {
  const db = createMockDb()
  const input = {
    projectId: 'proj-1',
    botId: 'bot-dev',
    conversationId: 'proj-1::bot-dev',
    tabId: 'tab-1',
    messageId: 'msg-1',
    sender: 'bot-dev',
    senderName: '开发',
    text: 'docker compose up -d --no-deps postgres',
    attachments: [
      { id: 'a1', kind: 'image', name: 'shot.png', mimeType: 'image/png', size: 123, path: '/tmp/a1.png', previewDataUrl: 'data:image/png;base64,AAA' },
    ],
  }

  const first = toggleFavorite(db, input)
  assert.equal(first.favorited, true)
  assert.equal(first.favorites.length, 1)
  assert.equal(first.favorites[0].attachments?.[0].previewDataUrl, undefined)

  // Toggling same messageId removes it
  const second = toggleFavorite(db, input)
  assert.equal(second.favorited, false)
  assert.equal(second.favorites.length, 0)

  // Re-add then remove by id
  const third = toggleFavorite(db, input)
  assert.equal(listFavorites(db).length, 1)
  const removed = removeFavorite(db, third.item.id)
  assert.equal(removed.favorites.length, 0)
})
