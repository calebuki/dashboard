import { spawn } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import { access, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BrainAiProvider,
  BrainBriefingData,
  BrainCompletedItem,
  BrainFocusItem,
  BrainIdeaItem,
  BrainIdeaProvenance,
  BrainIdeaUpdateResult,
  BrainRefreshResult,
  BrainStaleProject
} from '../../src/types'
import {
  buildBriefingPrompt,
  normalizeGeneratedBriefing,
  parseBriefingMarkdown,
  parseIdeaNote,
  parseProjectOverview,
  parseWeeklyLog,
  updateFrontmatterStatus,
  type ParsedBriefingMarkdown,
  type ParsedProjectOverview
} from '../../src/lib/briefing'
import { isoWeekRange } from '../../src/lib/brain'
import { fromDateKey, toDateKey } from '../../src/lib/date'
import { readBrainConfigFull, resolveSafeVaultPath } from './brain'

const DEFAULT_MODELS: Record<Exclude<BrainAiProvider, 'cli'>, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-sonnet-4-5'
}

const PROVIDER_NAMES: Record<BrainAiProvider, string> = {
  gemini: 'Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  cli: 'CLI'
}

const exists = (target: string) =>
  access(target).then(
    () => true,
    () => false
  )

async function readTextSafe(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

async function listMarkdownFiles(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return entries
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.endsWith('.md') &&
          !entry.name.startsWith('.') &&
          entry.name.toLowerCase() !== 'readme.md' &&
          entry.name.toLowerCase() !== 'index.md'
      )
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

async function discoverProjects(vaultPath: string): Promise<string[]> {
  try {
    const entries = await readdir(join(vaultPath, '01_Projects'), { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function emptyBriefing(vaultPath: string, weekKey: string): BrainBriefingData {
  return {
    vaultExists: false,
    vaultPath,
    hasAiBriefing: false,
    summary: '',
    focusNext: [],
    recentlyCompleted: [],
    weeklyTaskCount: 0,
    weeklyLogPath: `05_Logs/Weekly/${weekKey}.md`,
    ideas: [],
    projects: [],
    attention: { inboxCount: 0, inspirationCount: 0, staleProjects: [] }
  }
}

async function readAllIdeas(vaultPath: string): Promise<BrainIdeaItem[]> {
  const dirs: { folder: string; provenance: BrainIdeaProvenance }[] = [
    { folder: '04_Ideas/agent-proposals', provenance: 'agent' },
    { folder: '04_Ideas/manual', provenance: 'user' }
  ]

  const all: BrainIdeaItem[] = []
  for (const { folder, provenance } of dirs) {
    const files = await listMarkdownFiles(join(vaultPath, folder))
    const contents = await Promise.all(
      files.map(async (file) => ({
        relativePath: `${folder}/${file}`,
        content: await readTextSafe(join(vaultPath, folder, file))
      }))
    )
    for (const item of contents) {
      if (!item.content) continue
      const parsed = parseIdeaNote(item.relativePath, provenance, item.content)
      if (parsed.status === 'archived' || parsed.status === 'done') continue
      all.push(parsed)
    }
  }
  return all
}

async function findWeeklyLog(
  vaultPath: string,
  now: Date
): Promise<{ relativePath: string; content: string | null }> {
  const { weekKey } = isoWeekRange(toDateKey(now))
  const currentRel = `05_Logs/Weekly/${weekKey}.md`
  const currentContent = await readTextSafe(join(vaultPath, currentRel))
  if (currentContent !== null) return { relativePath: currentRel, content: currentContent }

  const weeklyFiles = await listMarkdownFiles(join(vaultPath, '05_Logs', 'Weekly'))
  const latest = weeklyFiles.filter((name) => /^\d{4}-W\d{2}\.md$/i.test(name)).pop()
  if (!latest) return { relativePath: currentRel, content: null }
  const latestRel = `05_Logs/Weekly/${latest}`
  return { relativePath: latestRel, content: await readTextSafe(join(vaultPath, latestRel)) }
}

/** Reads `_meta/briefing.md` together with live Brain2 projects, ideas, weekly logs, and triage counts. */
export async function readBrainBriefing(userDataPath: string, now = new Date()): Promise<BrainBriefingData> {
  const config = await readBrainConfigFull(userDataPath)
  const { weekKey } = isoWeekRange(toDateKey(now))
  if (!config.vaultPath || !(await exists(config.vaultPath))) {
    return emptyBriefing(config.vaultPath, weekKey)
  }

  const vaultPath = config.vaultPath
  const [projects, briefingRaw, ideasRaw, weeklyInfo, inboxFiles, inspoFiles] = await Promise.all([
    discoverProjects(vaultPath),
    readTextSafe(join(vaultPath, '_meta', 'briefing.md')),
    readAllIdeas(vaultPath),
    findWeeklyLog(vaultPath, now),
    listMarkdownFiles(join(vaultPath, '00_Inbox')),
    listMarkdownFiles(join(vaultPath, '03_Inspiration', 'Twitter'))
  ])

  const projectOverviews = (
    await Promise.all(
      projects.map(async (project): Promise<ParsedProjectOverview | null> => {
        const rel = `01_Projects/${project}/overview.md`
        const md = await readTextSafe(join(vaultPath, rel))
        return md ? parseProjectOverview(project, rel, md) : null
      })
    )
  ).filter((item): item is ParsedProjectOverview => item !== null)

  const parsedAi: ParsedBriefingMarkdown | null = briefingRaw ? parseBriefingMarkdown(briefingRaw) : null
  const weekly = weeklyInfo.content ? parseWeeklyLog(weeklyInfo.content) : { highlights: [], completedTaskCount: 0 }

  // Focus next: prefer AI briefing; fall back to open checkboxes / handoffs from active projects.
  const focusNext: BrainFocusItem[] = parsedAi?.focusNext.length
    ? parsedAi.focusNext
    : projectOverviews
        .flatMap((overview) => {
          const items: BrainFocusItem[] = overview.focusItems.map((title) => ({
            title,
            project: overview.project,
            relativePath: overview.relativePath,
            source: 'vault' as const
          }))
          if (items.length === 0 && overview.exactNextStep) {
            items.push({
              title: overview.exactNextStep,
              project: overview.project,
              relativePath: overview.relativePath,
              source: 'vault'
            })
          }
          return items
        })
        .slice(0, 6)

  // Recently completed: prefer AI briefing; fall back to weekly project highlights & handoffs.
  const recentlyCompleted: BrainCompletedItem[] = parsedAi?.recentlyCompleted.length
    ? parsedAi.recentlyCompleted
    : [
        ...weekly.highlights.map((h) => ({
          title: h.text,
          project: h.project,
          source: 'weekly' as const
        })),
        ...projectOverviews
          .filter((o) => o.lastHandoffSummary)
          .map((o) => ({
            title: o.lastHandoffSummary!,
            project: o.project,
            date: o.lastHandoffDate,
            source: 'handoff' as const
          }))
      ].slice(0, 6)

  // Annotate ideas with AI suggestions from _meta/briefing.md and sort consistently.
  const hintByPath = new Map<string, { reason?: string }>()
  const hintByTitle = new Map<string, { reason?: string }>()
  for (const hint of parsedAi?.suggestedIdeas ?? []) {
    if (hint.relativePath) hintByPath.set(hint.relativePath.toLowerCase(), { reason: hint.reason })
    hintByTitle.set(hint.title.toLowerCase(), { reason: hint.reason })
  }

  const ideas = ideasRaw
    .map((idea): BrainIdeaItem => {
      const hint =
        hintByPath.get(idea.relativePath.toLowerCase()) ?? hintByTitle.get(idea.title.toLowerCase())
      return hint
        ? { ...idea, aiRecommended: true, aiReason: hint.reason }
        : idea
    })
    .sort((a, b) => {
      const score = (item: BrainIdeaItem) =>
        (item.status === 'shortlisted' ? 4 : 0) + (item.aiRecommended ? 2 : 0)
      const diff = score(b) - score(a)
      if (diff !== 0) return diff
      return (b.updated || b.created).localeCompare(a.updated || a.created) || a.title.localeCompare(b.title)
    })

  // Check stale active projects (>= 10 days since updated)
  const todayMs = fromDateKey(toDateKey(now)).getTime()
  const staleProjects: BrainStaleProject[] = []
  for (const overview of projectOverviews) {
    if (!overview.updated || !/^\d{4}-\d{2}-\d{2}$/.test(overview.updated)) continue
    if (overview.status === 'archived' || overview.status === 'done') continue
    const daysStale = Math.floor((todayMs - fromDateKey(overview.updated).getTime()) / 86_400_000)
    if (daysStale >= 10) {
      staleProjects.push({
        name: overview.project,
        updated: overview.updated,
        daysStale,
        relativePath: overview.relativePath
      })
    }
  }

  return {
    vaultExists: true,
    vaultPath,
    hasAiBriefing: Boolean(parsedAi),
    generatedAt: parsedAi?.generatedAt,
    generatedBy: parsedAi?.generatedBy,
    summary: parsedAi?.summary ?? '',
    focusNext,
    recentlyCompleted,
    weeklyTaskCount: weekly.completedTaskCount,
    weeklyLogPath: weeklyInfo.relativePath,
    ideas,
    projects,
    attention: {
      inboxCount: inboxFiles.length,
      inspirationCount: inspoFiles.length,
      staleProjects
    }
  }
}

function isIdeaPathAllowed(relativePath: string): boolean {
  const posix = relativePath.replace(/\\/g, '/')
  return (
    posix.endsWith('.md') &&
    (posix.startsWith('04_Ideas/manual/') || posix.startsWith('04_Ideas/agent-proposals/'))
  )
}

/** Updates only frontmatter `status` and `updated` on an idea note inside `04_Ideas/`. */
export async function updateBrainIdeaStatus(
  userDataPath: string,
  relativePath: string,
  status: 'shortlisted' | 'seed' | 'proposed' | 'archived',
  now = new Date()
): Promise<BrainIdeaUpdateResult> {
  const config = await readBrainConfigFull(userDataPath)
  if (!config.vaultPath || !(await exists(config.vaultPath))) {
    return { ok: false, error: 'Brain2 vault folder was not found.' }
  }
  if (!isIdeaPathAllowed(relativePath)) {
    return { ok: false, error: 'Only idea notes under 04_Ideas/ can be updated.' }
  }

  try {
    const absPath = resolveSafeVaultPath(config.vaultPath, relativePath)
    const content = await readFile(absPath, 'utf8')
    const nextContent = updateFrontmatterStatus(content, status, toDateKey(now))
    const tempPath = `${absPath}.tmp`
    await writeFile(tempPath, nextContent, 'utf8')
    await rename(tempPath, absPath)
    return { ok: true, briefing: await readBrainBriefing(userDataPath, now) }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not update idea status.'
    }
  }
}

/** Assembles a bounded vault prompt suitable for LLM generation or copying to clipboard. */
export async function buildVaultBriefingPrompt(
  userDataPath: string,
  now = new Date()
): Promise<{ ok: boolean; prompt?: string; error?: string }> {
  const config = await readBrainConfigFull(userDataPath)
  if (!config.vaultPath || !(await exists(config.vaultPath))) {
    return { ok: false, error: 'Brain2 vault folder was not found. Pick it in Settings.' }
  }

  const vaultPath = config.vaultPath
  const today = toDateKey(now)
  const [projects, ideas, weeklyInfo, inboxFiles, inspoFiles] = await Promise.all([
    discoverProjects(vaultPath),
    readAllIdeas(vaultPath),
    findWeeklyLog(vaultPath, now),
    listMarkdownFiles(join(vaultPath, '00_Inbox')),
    listMarkdownFiles(join(vaultPath, '03_Inspiration', 'Twitter'))
  ])

  const projectSnippets = (
    await Promise.all(
      projects.map(async (project) => {
        const md = await readTextSafe(join(vaultPath, '01_Projects', project, 'overview.md'))
        if (!md) return ''
        return `### ${project}\n${md.slice(0, 1400)}`
      })
    )
  )
    .filter(Boolean)
    .join('\n\n')

  const ideasMarkdown = ideas
    .slice(0, 20)
    .map(
      (idea) =>
        `- [${idea.provenance === 'agent' ? 'agent' : 'user'}] ${idea.relativePath} | title: "${idea.title}" | status: ${idea.status} | projects: [${idea.projects.join(', ')}] | summary: ${idea.summary}`
    )
    .join('\n')

  const prompt = buildBriefingPrompt({
    today,
    projectsMarkdown: projectSnippets,
    weeklyMarkdown: (weeklyInfo.content ?? '').slice(0, 2200),
    ideasMarkdown,
    inboxTitles: inboxFiles.slice(0, 15),
    inspirationTitles: inspoFiles.slice(0, 15)
  })

  return { ok: true, prompt }
}

async function callGemini(apiKey: string, model: string, prompt: string): Promise<string> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.3 }
    }),
    signal: AbortSignal.timeout(60_000)
  })
  const payload = (await res.json().catch(() => ({}))) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[]
    error?: { message?: string }
  }
  if (!res.ok) {
    throw new Error(payload.error?.message || `Gemini returned HTTP ${res.status}`)
  }
  const text = payload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  if (!text.trim()) throw new Error('Gemini returned an empty response.')
  return text
}

async function callOpenAi(apiKey: string, model: string, prompt: string): Promise<string> {
  const send = async (includeTemperature: boolean) => {
    const body: Record<string, unknown> = {
      model,
      messages: [{ role: 'user', content: prompt }]
    }
    if (includeTemperature) body.temperature = 0.3
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000)
    })
    const payload = (await res.json().catch(() => ({}))) as {
      choices?: { message?: { content?: string } }[]
      error?: { message?: string }
    }
    return { res, payload }
  }

  let { res, payload } = await send(true)
  if (!res.ok && res.status === 400 && /temperature/i.test(payload.error?.message ?? '')) {
    ;({ res, payload } = await send(false))
  }
  if (!res.ok) {
    throw new Error(payload.error?.message || `OpenAI returned HTTP ${res.status}`)
  }
  const text = payload.choices?.[0]?.message?.content ?? ''
  if (!text.trim()) throw new Error('OpenAI returned an empty response.')
  return text
}

async function callAnthropic(apiKey: string, model: string, prompt: string): Promise<string> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      max_tokens: 1800,
      messages: [{ role: 'user', content: prompt }]
    }),
    signal: AbortSignal.timeout(60_000)
  })
  const payload = (await res.json().catch(() => ({}))) as {
    content?: { type?: string; text?: string }[]
    error?: { message?: string }
  }
  if (!res.ok) {
    throw new Error(payload.error?.message || `Anthropic returned HTTP ${res.status}`)
  }
  const text = payload.content?.map((block) => block.text ?? '').join('') ?? ''
  if (!text.trim()) throw new Error('Anthropic returned an empty response.')
  return text
}

async function runCliCommand(command: string, vaultPath: string, prompt: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, {
      cwd: vaultPath,
      shell: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      rejectPromise(new Error('CLI briefing command timed out after 90s.'))
    }, 90_000)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      rejectPromise(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        rejectPromise(new Error(stderr.trim() || `CLI exited with code ${code}`))
      } else {
        resolvePromise(stdout)
      }
    })
    child.stdin.write(prompt)
    child.stdin.end()
  })
}

async function getMtimeMs(filePath: string): Promise<number> {
  try {
    return (await stat(filePath)).mtimeMs
  } catch {
    return 0
  }
}

/** Calls the configured AI provider or CLI to synthesize and write `_meta/briefing.md`. */
export async function refreshBrainBriefing(
  userDataPath: string,
  now = new Date()
): Promise<BrainRefreshResult> {
  const config = await readBrainConfigFull(userDataPath)
  if (!config.vaultPath || !(await exists(config.vaultPath))) {
    return { ok: false, error: 'Brain2 vault folder was not found. Pick it in Settings.' }
  }

  const promptRes = await buildVaultBriefingPrompt(userDataPath, now)
  if (!promptRes.ok || !promptRes.prompt) {
    return { ok: false, error: promptRes.error ?? 'Could not build briefing prompt.' }
  }

  const provider = config.aiProvider
  const briefingAbs = resolveSafeVaultPath(config.vaultPath, '_meta/briefing.md')
  await mkdir(join(config.vaultPath, '_meta'), { recursive: true })

  try {
    if (provider === 'cli') {
      if (!config.aiCliCommand) {
        return {
          ok: false,
          error: 'Add a CLI command in Settings -> Brain2, or switch to an API key.'
        }
      }
      const beforeMtime = await getMtimeMs(briefingAbs)
      const stdout = await runCliCommand(config.aiCliCommand, config.vaultPath, promptRes.prompt)
      const afterMtime = await getMtimeMs(briefingAbs)
      if (afterMtime <= beforeMtime) {
        const normalized = normalizeGeneratedBriefing(stdout, `CLI (${config.aiCliCommand})`, now)
        if (!normalized) {
          return {
            ok: false,
            error: 'CLI output did not include a valid briefing. Check your command or use Copy prompt.'
          }
        }
        const tempPath = `${briefingAbs}.tmp`
        await writeFile(tempPath, normalized, 'utf8')
        await rename(tempPath, briefingAbs)
      }
      return {
        ok: true,
        providerLabel: 'CLI',
        briefing: await readBrainBriefing(userDataPath, now)
      }
    }

    if (!config.aiApiKey) {
      return {
        ok: false,
        error: `Add a ${PROVIDER_NAMES[provider]} API key in Settings -> Brain2, switch to CLI, or use Copy prompt.`
      }
    }

    const model = config.aiModel || DEFAULT_MODELS[provider]
    const raw =
      provider === 'gemini'
        ? await callGemini(config.aiApiKey, model, promptRes.prompt)
        : provider === 'openai'
          ? await callOpenAi(config.aiApiKey, model, promptRes.prompt)
          : await callAnthropic(config.aiApiKey, model, promptRes.prompt)

    const providerLabel = `${PROVIDER_NAMES[provider]} (${model})`
    const normalized = normalizeGeneratedBriefing(raw, providerLabel, now)
    if (!normalized) {
      return {
        ok: false,
        error: `${PROVIDER_NAMES[provider]} returned an unexpected format. Try refreshing again.`
      }
    }

    const tempPath = `${briefingAbs}.tmp`
    await writeFile(tempPath, normalized, 'utf8')
    await rename(tempPath, briefingAbs)

    return {
      ok: true,
      providerLabel,
      briefing: await readBrainBriefing(userDataPath, now)
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to refresh Brain2 briefing.'
    }
  }
}

/** Watches key Brain2 folders with a 400ms debounce so external agent updates appear live. */
export function createVaultWatcher(vaultPath: string, onChange: () => void): () => void {
  const targets = [
    join(vaultPath, '_meta'),
    join(vaultPath, '01_Projects'),
    join(vaultPath, '04_Ideas'),
    join(vaultPath, '05_Logs', 'Weekly')
  ]
  const watchers: FSWatcher[] = []
  let timer: NodeJS.Timeout | null = null

  const trigger = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      onChange()
    }, 400)
  }

  for (const dir of targets) {
    try {
      const watcher = watch(dir, { recursive: process.platform !== 'linux' }, (_event, filename) => {
        if (typeof filename === 'string' && filename.endsWith('.tmp')) return
        trigger()
      })
      watcher.on('error', () => {
        // Ignore transient watch errors on deleted/unmounted directories
      })
      watchers.push(watcher)
    } catch {
      // Directory may not exist yet; skip gracefully
    }
  }

  return () => {
    if (timer) clearTimeout(timer)
    for (const watcher of watchers) {
      try {
        watcher.close()
      } catch {
        // Ignore close errors
      }
    }
  }
}
