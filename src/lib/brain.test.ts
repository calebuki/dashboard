import { describe, expect, it } from 'vitest'
import type { Task } from '../types'
import {
  buildWeeklyTasksSection,
  classifyBrainCapture,
  completedTasksDigest,
  formatBrainMarkdown,
  formatProjectOverviewMarkdown,
  isoWeekRange,
  mergeWeeklyLogContent,
  sanitizeProjectName,
  slugifyTitle
} from './brain'

const projects = ['Crumbs', 'Dashboard', 'Kite', 'LightingSim', 'Personal-Website', 'Sapling']

const baseTask = (overrides: Partial<Task>): Task => ({
  id: 'task-1',
  title: 'Test task',
  notes: '',
  category: 'work',
  dueDate: '2026-11-29',
  estimateMinutes: 20,
  recurrence: null,
  priority: 2,
  completed: false,
  completedDates: [],
  rollover: true,
  rolloverCount: 0,
  createdAt: '2026-11-29T10:00:00.000Z',
  updatedAt: '2026-11-29T10:00:00.000Z',
  ...overrides
})

describe('classifyBrainCapture', () => {
  it('routes X/Twitter URLs to 03_Inspiration/Twitter and links matched projects', () => {
    const result = classifyBrainCapture(
      {
        text: 'Love this smooth pill transition for Sapling https://x.com/example/status/12345',
        why: 'Feels super snappy without blur'
      },
      projects
    )
    expect(result.section).toBe('inspiration')
    expect(result.folder).toBe('03_Inspiration/Twitter')
    expect(result.type).toBe('inspiration')
    expect(result.status).toBe('saved')
    expect(result.projects).toEqual(['Sapling'])
    expect(result.url).toBe('https://x.com/example/status/12345')
  })

  it('routes design notes and UI/motion keywords to 02_Design_Library', () => {
    const result = classifyBrainCapture(
      {
        text: 'Use Barlow 800 weight with 2px hairline borders for the TripTracker card #design'
      },
      projects
    )
    expect(result.section).toBe('design')
    expect(result.folder).toBe('02_Design_Library')
    expect(result.projects).toEqual(['Crumbs'])
    expect(result.tags).toContain('design')
    expect(result.tags).toContain('project/crumbs')
  })

  it('routes project-prefixed notes to 01_Projects/<Project>/notes', () => {
    const result = classifyBrainCapture(
      {
        text: 'decision: keep Dashboard Brain2 vault path out of Supabase sync'
      },
      projects
    )
    expect(result.section).toBe('project')
    expect(result.folder).toBe('01_Projects/Dashboard/notes')
    expect(result.projects).toEqual(['Dashboard'])
  })

  it('routes bare non-Twitter URLs to 00_Inbox and defaults ideas to 04_Ideas/manual', () => {
    const inboxResult = classifyBrainCapture({ text: 'https://example.com/article' }, projects)
    expect(inboxResult.section).toBe('inbox')
    expect(inboxResult.folder).toBe('00_Inbox')

    const ideaResult = classifyBrainCapture(
      { text: 'Build a weekly digest generator for Sapling islands' },
      projects
    )
    expect(ideaResult.section).toBe('idea')
    expect(ideaResult.folder).toBe('04_Ideas/manual')
    expect(ideaResult.projects).toEqual(['Sapling'])
  })

  it('respects explicit section overrides and formats clean YAML frontmatter', () => {
    const classified = classifyBrainCapture(
      { text: 'Custom card note', section: 'design', project: 'Crumbs', why: 'Good spacing' },
      projects
    )
    expect(classified.section).toBe('design')
    const md = formatBrainMarkdown(
      classified,
      { text: 'Custom card note', why: 'Good spacing' },
      new Date(2026, 10, 29, 12, 0)
    )
    expect(md).toContain('type: design')
    expect(md).toContain('projects: ["[[Crumbs]]"]')
    expect(md).toContain('## Why I Saved This')
    expect(md).toContain('Good spacing')
    expect(slugifyTitle('Hello, Sapling! (v2) — Test')).toBe('hello-sapling-v2-test')
    expect(sanitizeProjectName('  Sound Drop: v2?  ')).toBe('Sound-Drop-v2')
    expect(sanitizeProjectName('...')).toBe('')
    const overview = formatProjectOverviewMarkdown('Sound-Drop', new Date(2026, 10, 29))
    expect(overview).toContain('# Sound-Drop')
    expect(overview).toContain('projects: ["[[Sound-Drop]]"]')
  })
})

describe('weekly completed tasks sync', () => {
  it('computes Monday-Sunday ISO week bounds', () => {
    expect(isoWeekRange('2026-11-29')).toEqual({
      weekKey: '2026-W48',
      start: '2026-11-23',
      end: '2026-11-29'
    })
  })

  it('formats completed one-off and recurring tasks within the week and preserves manual sections', () => {
    const tasks: Task[] = [
      baseTask({
        id: 't1',
        title: 'Ship Brain2 integration',
        category: 'work',
        completed: true,
        completedAt: '2026-11-29T18:00:00.000Z'
      }),
      baseTask({
        id: 't2',
        title: '20 minute walk',
        category: 'personal',
        recurrence: { kind: 'daily' },
        completedDates: ['2026-11-24', '2026-11-29', '2026-11-15']
      }),
      baseTask({
        id: 't3',
        title: 'Last week task',
        category: 'school',
        completed: true,
        completedAt: '2026-11-20T12:00:00.000Z'
      })
    ]

    const built = buildWeeklyTasksSection(tasks, '2026-11-29')
    expect(built.weekKey).toBe('2026-W48')
    expect(built.count).toBe(2)
    expect(built.block).toContain('### Work')
    expect(built.block).toContain('- [x] Ship Brain2 integration _(2026-11-29)_')
    expect(built.block).toContain('### Personal')
    expect(built.block).toContain('- [x] 20 minute walk _(2x this week)_')
    expect(built.block).not.toContain('Last week task')

    const existing = [
      '---',
      'type: weekly-log',
      'updated: 2026-11-23',
      '---',
      '',
      '# Week 2026-W48 (2026-11-23 – 2026-11-29)',
      '',
      '<!-- dashboard:completed:start -->',
      'old stuff',
      '<!-- dashboard:completed:end -->',
      '',
      '## Project Highlights',
      '',
      '- Kept manual highlight'
    ].join('\n')

    const merged = mergeWeeklyLogContent(
      existing,
      built.weekKey,
      { start: built.start, end: built.end },
      built.block,
      new Date(2026, 10, 29)
    )
    expect(merged).toContain('updated: 2026-11-29')
    expect(merged).toContain('- [x] Ship Brain2 integration')
    expect(merged).toContain('- Kept manual highlight')
    expect(merged).not.toContain('old stuff')
    expect(completedTasksDigest(tasks, '2026-11-29')).toContain('t1:Ship Brain2 integration')
  })
})
