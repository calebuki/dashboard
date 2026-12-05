import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn(async () => undefined) }
}))

const { setBrainConfig } = await import('./brain')
const { readBrainBriefing, refreshBrainBriefing, updateBrainIdeaStatus } = await import('./briefing')

describe('electron brain briefing', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads live vault ideas with provenance, weekly log, projects, and _meta/briefing.md', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain2-briefing-'))
    const userData = join(root, 'userData')
    const vault = join(root, 'Brain2')

    await mkdir(join(vault, '_meta'), { recursive: true })
    await mkdir(join(vault, '00_Inbox'), { recursive: true })
    await mkdir(join(vault, '01_Projects', 'Sapling'), { recursive: true })
    await mkdir(join(vault, '04_Ideas', 'manual'), { recursive: true })
    await mkdir(join(vault, '04_Ideas', 'agent-proposals'), { recursive: true })
    await mkdir(join(vault, '05_Logs', 'Weekly'), { recursive: true })

    await writeFile(
      join(vault, '00_Inbox', 'quick-note.md'),
      '# Quick capture\n',
      'utf8'
    )
    await writeFile(
      join(vault, '01_Projects', 'Sapling', 'overview.md'),
      '---\nstatus: in-progress\nupdated: 2026-11-29\n---\n# Sapling\n## Current Focus (In Progress)\n- [ ] Add Lilla Ö jobs\n',
      'utf8'
    )
    await writeFile(
      join(vault, '04_Ideas', 'manual', 'user-idea.md'),
      [
        '---',
        'type: idea',
        'status: seed',
        'source: dashboard',
        'projects: ["[[Sapling]]"]',
        'created: 2026-11-29',
        'updated: 2026-11-29',
        '---',
        '',
        '# User Idea Title',
        '',
        '## Capture',
        '',
        'Add custom deck export.'
      ].join('\n'),
      'utf8'
    )
    await writeFile(
      join(vault, '04_Ideas', 'agent-proposals', 'agent-idea.md'),
      [
        '---',
        'type: idea',
        'status: proposed',
        'source: agent',
        'projects: ["[[Sapling]]"]',
        'inspired_by: "[[01_Projects/Sapling/overview]]"',
        'created: 2026-11-29',
        'updated: 2026-11-29',
        '---',
        '',
        '# Agent Proposal Title',
        '',
        '## Proposal',
        '',
        'One-keystroke subtitle capture.'
      ].join('\n'),
      'utf8'
    )
    await writeFile(
      join(vault, '05_Logs', 'Weekly', '2026-W48.md'),
      '<!-- dashboard:completed:start -->\n- [x] Task A\n<!-- dashboard:completed:end -->\n## Project Highlights\n- **[[Sapling]]** — Shipped YouTube suggestions\n',
      'utf8'
    )
    await writeFile(
      join(vault, '_meta', 'briefing.md'),
      [
        '---',
        'type: briefing',
        'generated_by: "Antigravity"',
        'generated_at: "2026-11-29T18:00:00Z"',
        '---',
        '',
        '## Summary',
        'Sapling has strong momentum.',
        '',
        '## Focus Next',
        '- **[[Sapling]]** — Finish Lilla Ö jobs | Advances next island.',
        '',
        '## Recently Completed',
        '- **[[Sapling]]** — Shipped YouTube suggestions (2026-11-29)',
        '',
        '## Suggested Ideas',
        '- [agent] [[04_Ideas/agent-proposals/agent-idea|Agent Proposal Title]] — Fits current focus'
      ].join('\n'),
      'utf8'
    )

    await setBrainConfig(userData, { vaultPath: vault })
    const briefing = await readBrainBriefing(userData, new Date(2026, 10, 29, 18, 0))

    expect(briefing.vaultExists).toBe(true)
    expect(briefing.hasAiBriefing).toBe(true)
    expect(briefing.summary).toBe('Sapling has strong momentum.')
    expect(briefing.weeklyTaskCount).toBe(1)
    expect(briefing.attention.inboxCount).toBe(1)
    expect(briefing.ideas).toHaveLength(2)

    const agentIdea = briefing.ideas.find((i) => i.provenance === 'agent')
    const userIdea = briefing.ideas.find((i) => i.provenance === 'user')
    expect(agentIdea?.aiRecommended).toBe(true)
    expect(agentIdea?.aiReason).toBe('Fits current focus')
    expect(userIdea?.title).toBe('User Idea Title')
  })

  it('updates idea frontmatter status safely, hides archived notes, and blocks invalid paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain2-idea-status-'))
    const userData = join(root, 'userData')
    const vault = join(root, 'Brain2')
    await mkdir(join(vault, '04_Ideas', 'manual'), { recursive: true })
    await setBrainConfig(userData, { vaultPath: vault })

    const rel = '04_Ideas/manual/my-idea.md'
    await writeFile(
      join(vault, rel),
      '---\nstatus: seed\nupdated: 2026-11-29\n---\n\n# My Idea\n\n## Capture\n\nPreserve this body.',
      'utf8'
    )

    const shortlisted = await updateBrainIdeaStatus(userData, rel, 'shortlisted', new Date(2026, 10, 30))
    expect(shortlisted.ok).toBe(true)
    expect(shortlisted.briefing?.ideas[0].status).toBe('shortlisted')

    const archived = await updateBrainIdeaStatus(userData, rel, 'archived', new Date(2026, 10, 30))
    expect(archived.ok).toBe(true)
    expect(archived.briefing?.ideas).toHaveLength(0)

    const raw = await readFile(join(vault, rel), 'utf8')
    expect(raw).toContain('status: archived')
    expect(raw).toContain('Preserve this body.')

    const blocked = await updateBrainIdeaStatus(userData, '_meta/AGENTS.md', 'archived')
    expect(blocked.ok).toBe(false)

    const traversal = await updateBrainIdeaStatus(userData, '04_Ideas/manual/../../secret.md', 'archived')
    expect(traversal.ok).toBe(false)
  })

  it('refreshes _meta/briefing.md via Gemini API when configured', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain2-refresh-'))
    const userData = join(root, 'userData')
    const vault = join(root, 'Brain2')
    await mkdir(join(vault, '01_Projects', 'Dashboard'), { recursive: true })
    await writeFile(
      join(vault, '01_Projects', 'Dashboard', 'overview.md'),
      '---\nstatus: active\nupdated: 2026-11-29\n---\n# Dashboard\n## Current Focus (In Progress)\n- [ ] Test briefing refresh\n',
      'utf8'
    )

    await setBrainConfig(userData, {
      vaultPath: vault,
      aiProvider: 'gemini',
      aiApiKey: 'test-key-123'
    })

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: [
                    '# AI Briefing',
                    '## Summary',
                    'Freshly generated overview for Dashboard.',
                    '## Focus Next',
                    '- **[[Dashboard]]** — Ship companion window | Completes v0.8.0.',
                    '## Recently Completed',
                    '- **[[Dashboard]]** — Wired Brain2 IPC (2026-11-29)',
                    '## Suggested Ideas'
                  ].join('\n')
                }
              ]
            }
          }
        ]
      })
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await refreshBrainBriefing(userData, new Date(2026, 10, 29, 18, 30))
    expect(result.ok).toBe(true)
    expect(result.briefing?.summary).toBe('Freshly generated overview for Dashboard.')
    expect(result.briefing?.focusNext[0].project).toBe('Dashboard')

    const written = await readFile(join(vault, '_meta', 'briefing.md'), 'utf8')
    expect(written).toContain('generated_by: "Gemini (gemini-2.5-flash)"')
    expect(written).toContain('Freshly generated overview for Dashboard.')
  })

  it('omits deprecated temperature when calling Anthropic models like claude-opus-5-5', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain2-anthropic-'))
    const userData = join(root, 'userData')
    const vault = join(root, 'Brain2')
    await mkdir(join(vault, '01_Projects', 'Dashboard'), { recursive: true })
    await writeFile(
      join(vault, '01_Projects', 'Dashboard', 'overview.md'),
      '---\nstatus: active\nupdated: 2026-11-29\n---\n# Dashboard\n## Current Focus (In Progress)\n- [ ] Verify Anthropic refresh\n',
      'utf8'
    )

    await setBrainConfig(userData, {
      vaultPath: vault,
      aiProvider: 'anthropic',
      aiModel: 'claude-opus-5-5',
      aiApiKey: 'sk-ant-test'
    })

    let sentBody: Record<string, unknown> | null = null
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return {
        ok: true,
        status: 200,
        json: async () => ({
          content: [
            {
              type: 'text',
              text: [
                '# AI Briefing',
                '## Summary',
                'Anthropic refresh succeeded.',
                '## Focus Next',
                '- **[[Dashboard]]** — Keep shipping | Momentum is strong.',
                '## Recently Completed',
                '- **[[Dashboard]]** — Fixed Anthropic temperature (2026-11-29)',
                '## Suggested Ideas'
              ].join('\n')
            }
          ]
        })
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await refreshBrainBriefing(userData, new Date(2026, 10, 29, 23, 5))
    expect(result.ok).toBe(true)
    expect(sentBody).not.toBeNull()
    expect(sentBody!.model).toBe('claude-opus-5-5')
    expect('temperature' in sentBody!).toBe(false)
    expect(result.briefing?.summary).toBe('Anthropic refresh succeeded.')
  })
})
