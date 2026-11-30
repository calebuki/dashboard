import type { BrainCaptureInput, BrainTargetSection, Category, Task } from '../types'
import { addDays, fromDateKey, toDateKey, todayKey } from './date'

export interface ClassifiedBrainCapture {
  title: string
  section: BrainTargetSection
  folder: string
  type: 'idea' | 'design' | 'inspiration' | 'project-note' | 'inbox'
  status: 'seed' | 'reference' | 'saved' | 'open' | 'triage'
  projects: string[]
  tags: string[]
  url: string
  reason: string
}

const projectAliases: Record<string, string> = {
  sapling: 'Sapling',
  crumbs: 'Crumbs',
  triptracker: 'Crumbs',
  followmycrumbs: 'Crumbs',
  dashboard: 'Dashboard',
  portfolio: 'Personal-Website',
  'personal-website': 'Personal-Website',
  'personal website': 'Personal-Website',
  lightingsim: 'LightingSim',
  'lighting sim': 'LightingSim',
  kite: 'Kite'
}

const routingTags = new Set([
  'idea',
  'ideas',
  'design',
  'ui',
  'ux',
  'style',
  'motion',
  'twitter',
  'x',
  'inspo',
  'inspiration',
  'save',
  'project',
  'roadmap',
  'decision',
  'bug',
  'inbox',
  'triage'
])

const twitterTags = new Set(['twitter', 'x', 'inspo', 'inspiration', 'save'])
const designTags = new Set(['design', 'ui', 'ux', 'style', 'motion'])
const projectTags = new Set(['project', 'roadmap', 'decision', 'bug'])

const designKeywordPattern =
  /\b(typography|font|barlow|color|colour|palette|layout|animation|motion|component|button|pill|card|spacing|token|tokens|micro-?interaction|dark\s*mode|theme|css|tailwind|transition|icon|station|hairline)\b/i

const projectPrefixPattern = /^\s*(decision|roadmap|todo|next|bug|fix)\s*:/i

const areaOrder: { key: Category; label: string }[] = [
  { key: 'work', label: 'Work' },
  { key: 'personal', label: 'Personal' },
  { key: 'school', label: 'School' }
]

const WEEKLY_START_MARKER = '<!-- dashboard:completed:start -->'
const WEEKLY_END_MARKER = '<!-- dashboard:completed:end -->'

/** Computes the Monday-to-Sunday ISO week key (`YYYY-Www`) and bounds for a date key. */
export function isoWeekRange(dateKey = todayKey()): { weekKey: string; start: string; end: string } {
  const local = fromDateKey(dateKey)
  const day = local.getDay() || 7
  const monday = addDays(dateKey, 1 - day)
  const sunday = addDays(monday, 6)

  const utc = new Date(Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()))
  const utcDay = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - utcDay)
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  const weekKey = `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`
  return { weekKey, start: monday, end: sunday }
}

/** Converts arbitrary text into a safe, lowercase Windows/Obsidian filename slug. */
export function slugifyTitle(input: string): string {
  const ascii = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (ascii || 'capture').slice(0, 56).replace(/-+$/g, '') || 'capture'
}

/** Normalizes a new project name into a clean, Windows-safe folder name under `01_Projects/`. */
export function sanitizeProjectName(input: string): string {
  const cleaned = input
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
  return cleaned.slice(0, 48).replace(/[.\-]+$/g, '')
}

/** Formats a starter `01_Projects/<Project>/overview.md` matching `_meta/AGENTS.md`. */
export function formatProjectOverviewMarkdown(projectName: string, now = new Date()): string {
  const date = toDateKey(now)
  const tag = projectName.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  return [
    '---',
    'type: project',
    'status: in-progress',
    'source: dashboard',
    `projects: ["[[${projectName}]]"]`,
    `tags: [project/${tag}]`,
    'url: ""',
    `created: ${date}`,
    `updated: ${date}`,
    '---',
    '',
    `# ${projectName}`,
    '',
    '- **Repo:**',
    '- **Stack:**',
    '',
    '## What It Is',
    '',
    '## Current Focus (In Progress)',
    '',
    '- [ ] ',
    '',
    '## Next Up',
    '',
    '1. ',
    '',
    '## Future Backlog',
    '',
    '- ',
    '',
    '## Last Handoff',
    '',
    `- **Date:** ${date}`,
    '- **Summary:** Created from Dashboard quick capture.',
    '- **Exact Next Step:** ',
    ''
  ].join('\n')
}

export function extractUrls(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s)>\]"']+/gi)].map((m) => m[0].replace(/[.,;!?]+$/, ''))
}

export function isTwitterUrl(url: string): boolean {
  if (!url) return false
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    return ['x.com', 'twitter.com', 'mobile.twitter.com', 'fxtwitter.com', 'vxtwitter.com'].includes(host)
  } catch {
    return false
  }
}

function matchProjects(text: string, hashtags: string[], knownProjects: string[], explicit?: string): string[] {
  const matched = new Set<string>()
  const knownByLower = new Map(knownProjects.map((name) => [name.toLowerCase(), name]))

  if (explicit?.trim()) {
    const exact = knownByLower.get(explicit.trim().toLowerCase()) ?? explicit.trim()
    matched.add(exact)
  }

  for (const tag of hashtags) {
    const lower = tag.toLowerCase()
    const fromKnown = knownByLower.get(lower)
    if (fromKnown) matched.add(fromKnown)
    else if (projectAliases[lower]) matched.add(projectAliases[lower])
  }

  const lowerText = text.toLowerCase()
  for (const [lower, canonicalName] of knownByLower) {
    const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(lowerText)) matched.add(canonicalName)
  }
  for (const [alias, canonicalName] of Object.entries(projectAliases)) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(lowerText)) matched.add(canonicalName)
  }

  return [...matched]
}

function cleanTitle(rawText: string, url: string, matchedProjects: string[]): string {
  const firstLine =
    rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  let cleaned = firstLine
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/(^|\s)#([a-z0-9/_-]+)/gi, (full, prefix: string, tag: string) => {
      const lower = tag.toLowerCase()
      const isProjectTag =
        Boolean(projectAliases[lower]) || matchedProjects.some((p) => p.toLowerCase() === lower)
      return routingTags.has(lower) || isProjectTag ? prefix : full
    })
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned && url) {
    try {
      const parsed = new URL(url)
      if (isTwitterUrl(url)) {
        const parts = parsed.pathname.split('/').filter(Boolean)
        cleaned = parts[0] ? `Tweet from @${parts[0]}` : 'Twitter inspiration'
      } else {
        cleaned = `Saved link from ${parsed.hostname.replace(/^www\./, '')}`
      }
    } catch {
      cleaned = 'Saved link'
    }
  }

  if (!cleaned) cleaned = 'Untitled capture'
  return cleaned.length > 72 ? `${cleaned.slice(0, 69).trimEnd()}...` : cleaned
}

/** Classifies a quick capture into a Brain2 folder, type, tags, and linked projects. */
export function classifyBrainCapture(
  input: BrainCaptureInput,
  knownProjects: string[] = []
): ClassifiedBrainCapture {
  const rawText = input.text.trim()
  const urls = extractUrls(rawText)
  const url = (input.url?.trim() || urls[0] || '').trim()
  const hashtags = [...rawText.matchAll(/(?:^|\s)#([a-z0-9/_-]+)/gi)].map((m) => m[1])
  const lowerTags = new Set(hashtags.map((t) => t.toLowerCase()))
  const projects = matchProjects(rawText, hashtags, knownProjects, input.project)

  const textWithoutUrl = rawText.replace(/https?:\/\/\S+/gi, '').trim()
  let section: BrainTargetSection
  let reason: string

  if (input.section && input.section !== 'auto') {
    section = input.section
    reason = 'Selected manually'
  } else if (isTwitterUrl(url) || [...lowerTags].some((t) => twitterTags.has(t))) {
    section = 'inspiration'
    reason = isTwitterUrl(url) ? 'X/Twitter link detected' : 'Inspiration tag detected'
  } else if ([...lowerTags].some((t) => designTags.has(t)) || designKeywordPattern.test(rawText)) {
    section = 'design'
    reason = 'Design or UI/motion keyword detected'
  } else if (
    projects.length > 0 &&
    ([...lowerTags].some((t) => projectTags.has(t)) || projectPrefixPattern.test(rawText))
  ) {
    section = 'project'
    reason = `Matched project ${projects[0]} note`
  } else if (lowerTags.has('inbox') || lowerTags.has('triage') || (Boolean(url) && textWithoutUrl.length < 4)) {
    section = 'inbox'
    reason = url && textWithoutUrl.length < 4 ? 'Bare link sent to inbox' : 'Inbox tag detected'
  } else {
    section = 'idea'
    reason = 'Classified as brainstormed idea'
  }

  // If the user explicitly picked "project" without naming one, keep it safe in 00_Inbox.
  if (section === 'project' && projects.length === 0) {
    section = 'inbox'
    reason = 'No project selected; routed to inbox'
  }

  const folderBySection: Record<BrainTargetSection, string> = {
    inspiration: '03_Inspiration/Twitter',
    design: '02_Design_Library',
    project: `01_Projects/${projects[0]}/notes`,
    inbox: '00_Inbox',
    idea: '04_Ideas/manual'
  }

  const metaBySection: Record<
    BrainTargetSection,
    { type: ClassifiedBrainCapture['type']; status: ClassifiedBrainCapture['status']; baseTag: string }
  > = {
    inspiration: { type: 'inspiration', status: 'saved', baseTag: 'inspo/twitter' },
    design: { type: 'design', status: 'reference', baseTag: 'design' },
    project: { type: 'project-note', status: 'open', baseTag: 'project-note' },
    inbox: { type: 'inbox', status: 'triage', baseTag: 'inbox' },
    idea: { type: 'idea', status: 'seed', baseTag: 'idea' }
  }

  const meta = metaBySection[section]
  const tags = new Set<string>([meta.baseTag])
  for (const tag of [...hashtags, ...(input.tags ?? [])]) {
    const clean = tag.trim().toLowerCase()
    if (!clean) continue
    const isProjectName =
      Boolean(projectAliases[clean]) || projects.some((p) => p.toLowerCase() === clean)
    if (!isProjectName && !routingTags.has(clean)) tags.add(clean)
  }
  for (const project of projects) {
    tags.add(`project/${project.toLowerCase()}`)
  }

  return {
    title: cleanTitle(rawText, url, projects),
    section,
    folder: folderBySection[section],
    type: meta.type,
    status: meta.status,
    projects,
    tags: [...tags],
    url,
    reason
  }
}

function escapeYaml(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Formats a classified capture as Obsidian Markdown matching `_meta/AGENTS.md`. */
export function formatBrainMarkdown(
  classified: ClassifiedBrainCapture,
  input: BrainCaptureInput,
  now = new Date()
): string {
  const date = toDateKey(now)
  const projectsYaml = classified.projects.map((p) => `"[[${escapeYaml(p)}]]"`).join(', ')
  const tagsYaml = classified.tags.join(', ')
  const source = classified.section === 'inspiration' && isTwitterUrl(classified.url) ? 'twitter' : 'dashboard'
  const why = input.why?.trim() ?? ''

  const lines = [
    '---',
    `type: ${classified.type}`,
    `status: ${classified.status}`,
    `source: ${source}`,
    `projects: [${projectsYaml}]`,
    `tags: [${tagsYaml}]`,
    'inspired_by: ""',
    `url: "${escapeYaml(classified.url)}"`,
    `created: ${date}`,
    `updated: ${date}`,
    '---',
    '',
    `# ${classified.title}`,
    ''
  ]

  if (classified.url) {
    lines.push(`- **Source:** ${classified.url}`, '')
  }
  if (why) {
    lines.push('## Why I Saved This', '', why, '')
  }

  lines.push('## Capture', '', input.text.trim(), '')

  if (classified.section === 'inspiration' || classified.section === 'idea' || classified.section === 'inbox') {
    lines.push('## Agent Notes', '', '_Open for agent synthesis or triage._', '')
  }

  return lines.join('\n')
}

function taskCompletedInWeek(task: Task, start: string, end: string): boolean {
  if (task.recurrence) {
    return task.completedDates.some((date) => date >= start && date <= end)
  }
  if (!task.completed) return false
  const stamp = task.completedAt?.slice(0, 10) || task.dueDate || task.updatedAt.slice(0, 10)
  return stamp >= start && stamp <= end
}

/** Builds the Dashboard-owned weekly completed tasks Markdown block for an ISO week. */
export function buildWeeklyTasksSection(
  tasks: Task[],
  referenceDate = todayKey()
): { weekKey: string; start: string; end: string; count: number; block: string } {
  const { weekKey, start, end } = isoWeekRange(referenceDate)
  const completed = tasks.filter((task) => taskCompletedInWeek(task, start, end))

  const bodyLines = ['## Completed Tasks (Dashboard)', '']
  if (completed.length === 0) {
    bodyLines.push(`_No completed tasks logged for ${weekKey} yet._`)
  } else {
    for (const area of areaOrder) {
      const items = completed.filter((task) => task.category === area.key)
      if (!items.length) continue
      bodyLines.push(`### ${area.label}`)
      for (const task of items) {
        if (task.recurrence) {
          const hits = task.completedDates.filter((date) => date >= start && date <= end).length
          bodyLines.push(`- [x] ${task.title} _(${hits}x this week)_`)
        } else {
          const doneDate = task.completedAt?.slice(0, 10) || task.dueDate
          bodyLines.push(`- [x] ${task.title} _(${doneDate})_`)
        }
      }
      bodyLines.push('')
    }
  }

  const block = [WEEKLY_START_MARKER, ...bodyLines, WEEKLY_END_MARKER].join('\n').replace(/\n{3,}/g, '\n\n')
  return { weekKey, start, end, count: completed.length, block }
}

/** Merges the Dashboard completed-tasks block into an existing or new weekly log note. */
export function mergeWeeklyLogContent(
  existing: string | null,
  weekKey: string,
  range: { start: string; end: string },
  block: string,
  now = new Date()
): string {
  const date = toDateKey(now)
  if (!existing) {
    return [
      '---',
      'type: weekly-log',
      'status: active',
      'source: dashboard',
      'projects: []',
      'tags: [weekly-log]',
      `created: ${date}`,
      `updated: ${date}`,
      '---',
      '',
      `# Week ${weekKey} (${range.start} – ${range.end})`,
      '',
      block,
      '',
      '## Project Highlights',
      '',
      '- ',
      '',
      '## Inspiration & Ideas Captured',
      '',
      '- ',
      ''
    ].join('\n')
  }

  const updatedFrontmatter = existing.replace(/^updated:\s*.*$/m, `updated: ${date}`)
  const startIdx = updatedFrontmatter.indexOf(WEEKLY_START_MARKER)
  const endIdx = updatedFrontmatter.indexOf(WEEKLY_END_MARKER)

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    return (
      updatedFrontmatter.slice(0, startIdx) +
      block +
      updatedFrontmatter.slice(endIdx + WEEKLY_END_MARKER.length)
    )
  }

  const headingMatch = updatedFrontmatter.match(/^#\s+.+$/m)
  if (headingMatch && headingMatch.index !== undefined) {
    const insertAt = headingMatch.index + headingMatch[0].length
    return (
      updatedFrontmatter.slice(0, insertAt) +
      `\n\n${block}` +
      updatedFrontmatter.slice(insertAt)
    )
  }

  return `${updatedFrontmatter.trimEnd()}\n\n${block}\n`
}

/** Produces a stable fingerprint of completed tasks in the active week to skip no-op syncs. */
export function completedTasksDigest(tasks: Task[], referenceDate = todayKey()): string {
  const { weekKey, start, end } = isoWeekRange(referenceDate)
  const items = tasks
    .filter((task) => taskCompletedInWeek(task, start, end))
    .map((task) =>
      task.recurrence
        ? `${task.id}:${task.title}:${task.category}:${task.completedDates.filter((d) => d >= start && d <= end).join(',')}`
        : `${task.id}:${task.title}:${task.category}:${task.completedAt ?? task.dueDate}`
    )
    .sort()
  return `${weekKey}|${items.join(';')}`
}
