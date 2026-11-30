import type {
  BrainCompletedItem,
  BrainFocusItem,
  BrainIdeaItem,
  BrainIdeaProvenance
} from '../types'
import { toDateKey } from './date'

export interface ParsedBriefingIdeaHint {
  provenance: BrainIdeaProvenance
  relativePath?: string
  title: string
  reason?: string
}

export interface ParsedBriefingMarkdown {
  generatedAt?: string
  generatedBy?: string
  summary: string
  focusNext: BrainFocusItem[]
  recentlyCompleted: BrainCompletedItem[]
  suggestedIdeas: ParsedBriefingIdeaHint[]
}

export interface ParsedProjectOverview {
  project: string
  relativePath: string
  status: string
  updated: string
  focusItems: string[]
  lastHandoffDate?: string
  lastHandoffSummary?: string
  exactNextStep?: string
}

export interface ParsedWeeklyLog {
  highlights: { project?: string; text: string }[]
  completedTaskCount: number
}

const WEEKLY_START_MARKER = '<!-- dashboard:completed:start -->'
const WEEKLY_END_MARKER = '<!-- dashboard:completed:end -->'

const PROJECT_ROUTE_COLORS: Record<string, string> = {
  sapling: 'var(--route-jade)',
  crumbs: 'var(--route-tomato)',
  dashboard: 'var(--route-cobalt)',
  'personal-website': 'var(--route-tangerine)',
  lightingsim: 'var(--route-plum)',
  kite: 'var(--route-sky)'
}

const ROUTE_FALLBACKS = [
  'var(--route-cobalt)',
  'var(--route-jade)',
  'var(--route-tomato)',
  'var(--route-plum)',
  'var(--route-tangerine)',
  'var(--route-sky)',
  'var(--route-magenta)'
]

/** Deterministic route-colour CSS variable for a project dot. */
export function projectRouteColor(projectName: string): string {
  const key = projectName.trim().toLowerCase()
  if (PROJECT_ROUTE_COLORS[key]) return PROJECT_ROUTE_COLORS[key]
  let hash = 0
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  }
  return ROUTE_FALLBACKS[hash % ROUTE_FALLBACKS.length]
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return trimmed
}

/** Strips `[[...]]` wikilink brackets and optional `|alias`, keeping the readable label. */
export function stripWikilinks(value: string): string {
  return value.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) =>
    (alias ?? target.split('/').pop() ?? target).trim()
  )
}

/** Extracts the raw target path (without `.md`) from a `[[target|alias]]` wikilink. */
export function extractWikilinkTarget(value: string): string | undefined {
  const match = value.match(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/)
  return match ? match[1].trim() : undefined
}

/** Lightweight YAML frontmatter parser supporting scalars and inline `[a, b]` arrays. */
export function parseFrontmatter(markdown: string): {
  data: Record<string, string | string[]>
  body: string
} {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) return { data: {}, body: markdown }

  const data: Record<string, string | string[]> = {}
  const lines = match[1].split(/\r?\n/)
  for (const line of lines) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    let raw = line.slice(colon + 1).trim()
    // Strip trailing inline comments for unquoted scalars/arrays
    if (!raw.startsWith('"') && !raw.startsWith("'")) {
      const commentIdx = raw.indexOf(' #')
      if (commentIdx !== -1) raw = raw.slice(0, commentIdx).trim()
    }
    if (raw.startsWith('[') && raw.endsWith(']')) {
      const inner = raw.slice(1, -1).trim()
      if (!inner) {
        data[key] = []
      } else {
        data[key] = inner
          .split(',')
          .map((item) => unquote(item))
          .filter(Boolean)
      }
    } else {
      data[key] = unquote(raw)
    }
  }

  return { data, body: markdown.slice(match[0].length) }
}

/**
 * Surgically updates `status` and `updated` inside leading YAML frontmatter,
 * keeping the note body untouched.
 */
export function updateFrontmatterStatus(
  markdown: string,
  nextStatus: string,
  dateKey: string
): string {
  const match = markdown.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/)
  if (!match) {
    const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
    return [
      '---',
      `status: ${nextStatus}`,
      `updated: ${dateKey}`,
      '---',
      '',
      markdown
    ].join(eol)
  }

  const eol = match[1].includes('\r\n') ? '\r\n' : '\n'
  const lines = match[2].split(/\r?\n/)
  let sawStatus = false
  let sawUpdated = false

  const nextLines = lines.map((line) => {
    if (/^status\s*:/.test(line)) {
      sawStatus = true
      return `status: ${nextStatus}`
    }
    if (/^updated\s*:/.test(line)) {
      sawUpdated = true
      return `updated: ${dateKey}`
    }
    return line
  })

  if (!sawStatus) nextLines.push(`status: ${nextStatus}`)
  if (!sawUpdated) nextLines.push(`updated: ${dateKey}`)

  return `${match[1]}${nextLines.join(eol)}${match[3]}${markdown.slice(match[0].length)}`
}

function splitSections(body: string): Record<string, string> {
  const sections: Record<string, string> = {}
  let current = '_root'
  let buffer: string[] = []

  for (const line of body.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) {
      sections[current] = buffer.join('\n').trim()
      current = heading[1].toLowerCase()
      buffer = []
    } else {
      buffer.push(line)
    }
  }
  sections[current] = buffer.join('\n').trim()
  return sections
}

function parseProjectPrefix(line: string): { project?: string; rest: string } {
  const boldWiki = line.match(
    /^\*\*\[\[([^\]|]+)(?:\|([^\]]+))?\]\](?::)?\*\*\s*(?:[—–-]\s*|:\s*)?(.+)$/
  )
  if (boldWiki) {
    const project = (boldWiki[2] ?? boldWiki[1].split('/').pop() ?? boldWiki[1]).trim()
    return { project, rest: boldWiki[3].trim() }
  }
  const plainWiki = line.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]\s*(?:[—–-]|:\s*)\s*(.+)$/)
  if (plainWiki) {
    const project = (plainWiki[2] ?? plainWiki[1].split('/').pop() ?? plainWiki[1]).trim()
    return { project, rest: plainWiki[3].trim() }
  }
  const boldColonName = line.match(/^\*\*([^*\n:]+):\*\*\s+(.+)$/)
  if (boldColonName) {
    return { project: boldColonName[1].trim(), rest: boldColonName[2].trim() }
  }
  const boldName = line.match(/^\*\*([^*\n]+?)\*\*\s*(?:[—–-]|:\s*)\s*(.+)$/)
  if (boldName) {
    return { project: boldName[1].trim(), rest: boldName[2].trim() }
  }
  return { rest: line.trim() }
}

function normalizeIdeaPath(target?: string): string | undefined {
  if (!target) return undefined
  const clean = target.replace(/\\/g, '/').replace(/^\/+/, '')
  return clean.endsWith('.md') ? clean : `${clean}.md`
}

/** Parses `_meta/briefing.md` written by an agent or Dashboard manual refresh. */
export function parseBriefingMarkdown(markdown: string): ParsedBriefingMarkdown {
  const { data, body } = parseFrontmatter(markdown)
  const sections = splitSections(body)

  const summary = stripWikilinks(
    (sections['summary'] ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .join('\n')
  ).trim()

  const focusNext: BrainFocusItem[] = []
  const focusBlock = sections['focus next'] ?? ''
  for (const rawLine of focusBlock.split(/\r?\n/)) {
    const bullet = rawLine.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/)
    if (!bullet) continue
    const { project, rest } = parseProjectPrefix(bullet[1])
    const [titlePart, reasonPart] = rest.split(/\s+\|\s+/)
    const linkTarget = extractWikilinkTarget(bullet[1])
    const relativePath =
      linkTarget && linkTarget.includes('/')
        ? normalizeIdeaPath(linkTarget)
        : project
          ? `01_Projects/${project}/overview.md`
          : undefined
    const title = stripWikilinks(titlePart).trim()
    if (!title) continue
    focusNext.push({
      title,
      project,
      reason: reasonPart ? stripWikilinks(reasonPart).trim() : undefined,
      relativePath,
      source: 'ai'
    })
  }

  const recentlyCompleted: BrainCompletedItem[] = []
  const completedBlock = sections['recently completed'] ?? ''
  for (const rawLine of completedBlock.split(/\r?\n/)) {
    const bullet = rawLine.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/)
    if (!bullet) continue
    const { project, rest } = parseProjectPrefix(bullet[1])
    const dateMatch = rest.match(/\((\d{4}-\d{2}-\d{2})\)\s*$/)
    const cleanText = stripWikilinks(dateMatch ? rest.slice(0, dateMatch.index) : rest).trim()
    if (!cleanText) continue
    recentlyCompleted.push({
      title: cleanText,
      project,
      date: dateMatch?.[1],
      source: 'ai'
    })
  }

  const suggestedIdeas: ParsedBriefingIdeaHint[] = []
  const ideasBlock = sections['suggested ideas'] ?? ''
  for (const rawLine of ideasBlock.split(/\r?\n/)) {
    const bullet = rawLine.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/)
    if (!bullet) continue
    let line = bullet[1].trim()
    let provenance: BrainIdeaProvenance = 'agent'
    const tagMatch = line.match(/^\[(agent|user)\]\s*(.+)$/i)
    if (tagMatch) {
      provenance = tagMatch[1].toLowerCase() === 'user' ? 'user' : 'agent'
      line = tagMatch[2].trim()
    }
    const [headPart, ...reasonParts] = line.split(/\s+[—–-]\s+/)
    const linkTarget = extractWikilinkTarget(headPart)
    const relativePath = normalizeIdeaPath(linkTarget)
    if (relativePath?.startsWith('04_Ideas/manual/')) provenance = 'user'
    else if (relativePath?.startsWith('04_Ideas/agent-proposals/')) provenance = 'agent'

    const title = stripWikilinks(headPart).trim()
    if (!title) continue
    suggestedIdeas.push({
      provenance,
      relativePath,
      title,
      reason: reasonParts.length ? stripWikilinks(reasonParts.join(' — ')).trim() : undefined
    })
  }

  const generatedAt =
    typeof data.generated_at === 'string' && data.generated_at
      ? data.generated_at
      : typeof data.updated === 'string' && data.updated
        ? data.updated
        : undefined
  const generatedBy =
    typeof data.generated_by === 'string' && data.generated_by ? data.generated_by : undefined

  return {
    generatedAt,
    generatedBy,
    summary,
    focusNext,
    recentlyCompleted,
    suggestedIdeas
  }
}

/** Extracts active focus tasks and handoff metadata from `01_Projects/<Project>/overview.md`. */
export function parseProjectOverview(
  project: string,
  relativePath: string,
  markdown: string
): ParsedProjectOverview {
  const { data, body } = parseFrontmatter(markdown)
  const sections = splitSections(body)

  const focusSection = sections['current focus (in progress)'] ?? sections['current focus'] ?? ''
  const focusItems: string[] = []
  for (const line of focusSection.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s+\[\s\]\s+(.+)$/)
    if (match) {
      const cleaned = stripWikilinks(match[1]).trim()
      if (cleaned) focusItems.push(cleaned)
    }
  }

  const handoffSection = sections['last handoff'] ?? ''
  let lastHandoffDate: string | undefined
  let lastHandoffSummary: string | undefined
  let exactNextStep: string | undefined
  for (const line of handoffSection.split(/\r?\n/)) {
    const dateMatch = line.match(/^\s*-\s+\*\*Date:\*\*\s*(.+)$/)
    if (dateMatch) lastHandoffDate = dateMatch[1].trim()
    const summaryMatch = line.match(/^\s*-\s+\*\*Summary:\*\*\s*(.+)$/)
    if (summaryMatch) lastHandoffSummary = stripWikilinks(summaryMatch[1]).trim()
    const nextMatch = line.match(/^\s*-\s+\*\*Exact Next Step:\*\*\s*(.+)$/)
    if (nextMatch) exactNextStep = stripWikilinks(nextMatch[1]).trim()
  }

  return {
    project,
    relativePath,
    status: typeof data.status === 'string' ? data.status : 'active',
    updated: typeof data.updated === 'string' ? data.updated : '',
    focusItems,
    lastHandoffDate,
    lastHandoffSummary,
    exactNextStep
  }
}

/** Extracts project highlights and completed task count from `05_Logs/Weekly/YYYY-Www.md`. */
export function parseWeeklyLog(markdown: string): ParsedWeeklyLog {
  const startIdx = markdown.indexOf(WEEKLY_START_MARKER)
  const endIdx = markdown.indexOf(WEEKLY_END_MARKER)
  let completedTaskCount = 0
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const block = markdown.slice(startIdx, endIdx)
    for (const line of block.split(/\r?\n/)) {
      if (/^\s*-\s+\[[xX]\]\s+/.test(line)) completedTaskCount += 1
    }
  }

  const { body } = parseFrontmatter(markdown)
  const sections = splitSections(body)
  const highlightsBlock = sections['project highlights'] ?? ''
  const highlights: { project?: string; text: string }[] = []

  for (const line of highlightsBlock.split(/\r?\n/)) {
    const bullet = line.match(/^\s*-\s+(.+)$/)
    if (!bullet) continue
    const raw = bullet[1].trim()
    if (!raw) continue
    const { project, rest } = parseProjectPrefix(raw)
    const text = stripWikilinks(rest).trim()
    if (text) highlights.push({ project, text })
  }

  return { highlights, completedTaskCount }
}

/** Parses an idea markdown file from `04_Ideas/manual/` or `04_Ideas/agent-proposals/`. */
export function parseIdeaNote(
  relativePath: string,
  provenance: BrainIdeaProvenance,
  markdown: string
): BrainIdeaItem {
  const { data, body } = parseFrontmatter(markdown)
  const sections = splitSections(body)

  const headingMatch = body.match(/^#\s+(.+)$/m)
  const fallbackTitle = relativePath.split('/').pop()?.replace(/\.md$/i, '') ?? 'Untitled idea'
  const title = stripWikilinks(headingMatch ? headingMatch[1] : fallbackTitle).trim()

  const rawProjects = Array.isArray(data.projects)
    ? data.projects
    : typeof data.projects === 'string' && data.projects
      ? [data.projects]
      : []
  const projects = rawProjects.map((item) => stripWikilinks(item).trim()).filter(Boolean)

  const summarySource =
    sections['proposal'] ||
    sections['capture'] ||
    sections['why it fits'] ||
    sections['why i saved this'] ||
    sections['_root'] ||
    ''

  const summaryLines = summarySource
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('- **Source:**'))

  const rawSummary = stripWikilinks(summaryLines.join(' ')).replace(/\s+/g, ' ').trim()
  const summary = rawSummary.length > 220 ? `${rawSummary.slice(0, 217).trimEnd()}...` : rawSummary

  const inspiredByRaw = typeof data.inspired_by === 'string' ? stripWikilinks(data.inspired_by).trim() : ''

  return {
    title,
    relativePath: relativePath.replace(/\\/g, '/'),
    provenance,
    status: typeof data.status === 'string' && data.status ? data.status : provenance === 'agent' ? 'proposed' : 'seed',
    projects,
    summary,
    inspiredBy: inspiredByRaw || undefined,
    url: typeof data.url === 'string' && data.url ? data.url : undefined,
    created: typeof data.created === 'string' ? data.created : '',
    updated: typeof data.updated === 'string' ? data.updated : ''
  }
}

/** Splits a briefing summary (markdown bullets or prose) into crisp scannable lines. */
export function splitSummaryLines(summary: string): string[] {
  const trimmed = summary.trim()
  if (!trimmed) return []
  const rawLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim())
    .filter(Boolean)

  if (rawLines.length > 1) return rawLines

  // Single paragraph: split on sentence boundaries so prose never renders as a wall of text.
  const sentences = rawLines[0]
    .split(/(?<=[.!?])\s+(?=[A-Z0-9`])/)
    .map((s) => s.trim())
    .filter(Boolean)
  return sentences.length > 0 ? sentences : rawLines
}

/** Builds the prompt sent to an LLM/CLI (or copied to clipboard) to generate `_meta/briefing.md`. */
export function buildBriefingPrompt(context: {
  today: string
  projectsMarkdown: string
  weeklyMarkdown: string
  ideasMarkdown: string
  inboxTitles: string[]
  inspirationTitles: string[]
}): string {
  return [
    `Today is ${context.today}. You are synthesizing Caleb's Brain2 Obsidian vault into \`_meta/briefing.md\` for his Dashboard companion panel.`,
    '',
    'Output ONLY valid Markdown for `_meta/briefing.md` (no code fences around the entire document) using this exact structure:',
    '',
    '---',
    'type: briefing',
    'status: active',
    'source: agent',
    'generated_by: "AI"',
    `generated_at: "${new Date().toISOString()}"`,
    `created: ${context.today}`,
    `updated: ${context.today}`,
    '---',
    '',
    '# AI Briefing',
    '',
    '## Summary',
    '- 2 to 3 crisp, scannable bullets (max ~15 words each, no paragraph blocks)',
    '',
    '## Focus Next',
    '- **[[Project]]** — Short concrete action | Brief 1-line reason why now (3 to 5 items max)',
    '',
    '## Recently Completed',
    '- **[[Project]]** — Major milestone or completed batch (YYYY-MM-DD) (3 to 6 items max)',
    '',
    '## Suggested Ideas',
    '- [agent] [[04_Ideas/agent-proposals/slug|Title]] — Why it fits right now',
    '- [user] [[04_Ideas/manual/slug|Title]] — Why it fits right now',
    '(Keep `[agent]` for `04_Ideas/agent-proposals/` and `[user]` for `04_Ideas/manual/`.)',
    '',
    'Rules: Be plain and direct (no hype or filler). Only cite real projects, milestones, and idea paths from the vault context below.',
    '',
    '=== ACTIVE PROJECTS ===',
    context.projectsMarkdown || '(none)',
    '',
    '=== CURRENT WEEKLY LOG ===',
    context.weeklyMarkdown || '(none)',
    '',
    '=== ACTIVE IDEAS ===',
    context.ideasMarkdown || '(none)',
    '',
    `=== INBOX (${context.inboxTitles.length}) ===`,
    context.inboxTitles.join('\n') || '(empty)',
    '',
    `=== TWITTER INSPIRATION (${context.inspirationTitles.length}) ===`,
    context.inspirationTitles.join('\n') || '(empty)'
  ].join('\n')
}

/** Validates and normalizes LLM/CLI output into a clean `_meta/briefing.md` document. */
export function normalizeGeneratedBriefing(
  rawOutput: string,
  generatedBy: string,
  now = new Date()
): string | null {
  let text = rawOutput.trim()
  if (!text) return null

  const fenced = text.match(/^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n```$/i)
  if (fenced) text = fenced[1].trim()

  if (!/##\s+Focus Next/i.test(text) && !/##\s+Summary/i.test(text)) {
    return null
  }

  const dateKey = toDateKey(now)
  const iso = now.toISOString()
  const { body } = parseFrontmatter(text)
  const cleanBody = (body || text).trim()

  const frontmatter = [
    '---',
    'type: briefing',
    'status: active',
    'source: agent',
    `generated_by: "${generatedBy.replace(/"/g, '\\"')}"`,
    `generated_at: "${iso}"`,
    `created: ${dateKey}`,
    `updated: ${dateKey}`,
    '---'
  ].join('\n')

  return `${frontmatter}\n\n${cleanBody}\n`
}
