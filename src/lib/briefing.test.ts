import { describe, expect, it } from 'vitest'
import {
  normalizeGeneratedBriefing,
  parseBriefingMarkdown,
  parseFrontmatter,
  parseIdeaNote,
  parseProjectOverview,
  parseWeeklyLog,
  projectRouteColor,
  splitSummaryLines,
  updateFrontmatterStatus
} from './briefing'

describe('briefing vault parsers', () => {
  it('parses frontmatter and surgically updates status without altering note body', () => {
    const original = [
      '---',
      'type: idea',
      'status: seed',
      'source: dashboard',
      'projects: ["[[Personal-Website]]"]',
      'tags: [idea, project/personal-website]',
      'created: 2026-11-29',
      'updated: 2026-11-29',
      '---',
      '',
      '# Take more screenshots',
      '',
      '## Capture',
      '',
      'Keep my exact wording intact.'
    ].join('\n')

    const parsed = parseFrontmatter(original)
    expect(parsed.data.status).toBe('seed')
    expect(parsed.data.projects).toEqual(['[[Personal-Website]]'])

    const updated = updateFrontmatterStatus(original, 'shortlisted', '2026-11-30')
    expect(updated).toContain('status: shortlisted')
    expect(updated).toContain('updated: 2026-11-30')
    expect(updated.endsWith('Keep my exact wording intact.')).toBe(true)
  })

  it('parses _meta/briefing.md sections and provenance markers', () => {
    const md = [
      '---',
      'type: briefing',
      'generated_by: "Gemini"',
      'generated_at: "2026-11-29T18:30:00Z"',
      '---',
      '',
      '# AI Briefing',
      '',
      '## Summary',
      'Momentum is strong in [[Dashboard]] and [[Sapling]].',
      '',
      '## Focus Next',
      '- **[[Sapling]]** — Expand `jobLessons` to Lilla Ö | Unblocks next language island.',
      '- **[[Dashboard]]** — Ship docked companion window',
      '',
      '## Recently Completed',
      '- **[[Dashboard]]** — Added Brain2 quick capture (2026-11-29)',
      '',
      '## Suggested Ideas',
      '- [agent] [[04_Ideas/agent-proposals/2026-11-29-sapling-subtitles-quick-capture-to-notebook|Sapling Subtitles Quick Capture]] — Fits the YouTube loop',
      '- [user] [[04_Ideas/manual/2026-11-29-screenshots|Screenshots]] — Upgrades portfolio'
    ].join('\n')

    const parsed = parseBriefingMarkdown(md)
    expect(parsed.generatedBy).toBe('Gemini')
    expect(parsed.generatedAt).toBe('2026-11-29T18:30:00Z')
    expect(parsed.summary).toBe('Momentum is strong in Dashboard and Sapling.')
    expect(parsed.focusNext).toHaveLength(2)
    expect(parsed.focusNext[0]).toMatchObject({
      project: 'Sapling',
      title: 'Expand `jobLessons` to Lilla Ö',
      reason: 'Unblocks next language island.',
      source: 'ai'
    })
    expect(parsed.recentlyCompleted[0]).toMatchObject({
      project: 'Dashboard',
      title: 'Added Brain2 quick capture',
      date: '2026-11-29'
    })
    expect(parsed.suggestedIdeas).toEqual([
      {
        provenance: 'agent',
        relativePath: '04_Ideas/agent-proposals/2026-11-29-sapling-subtitles-quick-capture-to-notebook.md',
        title: 'Sapling Subtitles Quick Capture',
        reason: 'Fits the YouTube loop'
      },
      {
        provenance: 'user',
        relativePath: '04_Ideas/manual/2026-11-29-screenshots.md',
        title: 'Screenshots',
        reason: 'Upgrades portfolio'
      }
    ])
  })

  it('parses project overviews, weekly logs, and ideas', () => {
    const overview = parseProjectOverview(
      'Sapling',
      '01_Projects/Sapling/overview.md',
      [
        '---',
        'status: in-progress',
        'updated: 2026-11-29',
        '---',
        '# Sapling',
        '## Current Focus (In Progress)',
        '- [ ] Expand `jobLessons` mini-lessons',
        '- [x] Already finished item',
        '## Last Handoff',
        '- **Date:** 2026-11-29',
        '- **Summary:** Seeded overview.',
        '- **Exact Next Step:** Check git log.'
      ].join('\n')
    )
    expect(overview.focusItems).toEqual(['Expand `jobLessons` mini-lessons'])
    expect(overview.exactNextStep).toBe('Check git log.')

    const weekly = parseWeeklyLog(
      [
        '<!-- dashboard:completed:start -->',
        '- [x] Task one',
        '- [x] Task two',
        '<!-- dashboard:completed:end -->',
        '## Project Highlights',
        '- **[[Dashboard]]:** Added Quick Capture'
      ].join('\n')
    )
    expect(weekly.completedTaskCount).toBe(2)
    expect(weekly.highlights).toEqual([{ project: 'Dashboard', text: 'Added Quick Capture' }])

    const idea = parseIdeaNote(
      '04_Ideas/agent-proposals/2026-11-29-shared-crumbs-tokens-package.md',
      'agent',
      [
        '---',
        'status: proposed',
        'projects: ["[[Crumbs]]", "[[Dashboard]]"]',
        'inspired_by: "[[02_Design_Library/crumbs-design-system]]"',
        'created: 2026-11-29',
        'updated: 2026-11-29',
        '---',
        '# Shared Crumbs Design Tokens',
        '## Proposal',
        'Keep one canonical tokens stylesheet.'
      ].join('\n')
    )
    expect(idea.provenance).toBe('agent')
    expect(idea.projects).toEqual(['Crumbs', 'Dashboard'])
    expect(idea.inspiredBy).toBe('crumbs-design-system')
    expect(idea.summary).toBe('Keep one canonical tokens stylesheet.')
  })

  it('normalizes fenced generated briefings and rejects malformed output', () => {
    const fenced = [
      '```markdown',
      '---',
      'type: briefing',
      '---',
      '# AI Briefing',
      '## Summary',
      'All clear.',
      '## Focus Next',
      '- **[[Dashboard]]** — Test flow',
      '```'
    ].join('\n')

    const normalized = normalizeGeneratedBriefing(fenced, 'Gemini (gemini-2.5-flash)', new Date(2026, 10, 29, 12, 0))
    expect(normalized).toContain('generated_by: "Gemini (gemini-2.5-flash)"')
    expect(normalized).toContain('## Summary\nAll clear.')
    expect(normalized).not.toContain('```')

    expect(normalizeGeneratedBriefing('Just a random error string', 'Gemini')).toBeNull()
    expect(projectRouteColor('Sapling')).toBe('var(--route-jade)')
    expect(projectRouteColor('CustomProject')).toMatch(/^var\(--route-/)
    expect(splitSummaryLines('- First bullet\n- Second bullet')).toEqual(['First bullet', 'Second bullet'])
    expect(splitSummaryLines('First sentence. Second sentence.')).toEqual([
      'First sentence.',
      'Second sentence.'
    ])
  })
})
