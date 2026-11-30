import { safeStorage, shell } from 'electron'
import { access, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import type {
  BrainAiProvider,
  BrainCaptureInput,
  BrainCaptureRecord,
  BrainCaptureResult,
  BrainConfig,
  BrainCreateProjectResult,
  BrainTargetSection,
  BrainVaultStatus,
  BrainWeeklySyncResult,
  CompanionSide,
  Task
} from '../../src/types'
import {
  buildWeeklyTasksSection,
  classifyBrainCapture,
  formatBrainMarkdown,
  formatProjectOverviewMarkdown,
  isoWeekRange,
  mergeWeeklyLogContent,
  sanitizeProjectName,
  slugifyTitle
} from '../../src/lib/brain'
import { toDateKey } from '../../src/lib/date'

const DEFAULT_WINDOWS_VAULT = 'D:\\Obsidian\\Brain2'
const CONFIG_FILE = 'brain-config.json'

const exists = (target: string) =>
  access(target).then(
    () => true,
    () => false
  )

function toPosix(pathValue: string): string {
  return pathValue.replace(/\\/g, '/')
}

/** Resolves a vault-relative path and rejects any traversal outside `vaultPath`. */
export function resolveSafeVaultPath(vaultPath: string, relativePath: string): string {
  const root = resolve(vaultPath)
  const candidate = resolve(root, relativePath)
  const rel = relative(root, candidate)
  if (!rel || rel.startsWith('..') || rel.includes('..')) {
    throw new Error('Path escapes the configured Brain2 vault.')
  }
  return candidate
}

export interface FullBrainConfig {
  vaultPath: string
  syncWeeklyTasks: boolean
  aiProvider: BrainAiProvider
  aiModel: string
  aiApiKey: string
  aiCliCommand: string
  companionSide: CompanionSide
  companionDocked: boolean
}

interface StoredBrainConfig {
  vaultPath?: string
  syncWeeklyTasks?: boolean
  aiProvider?: BrainAiProvider
  aiModel?: string
  aiApiKey?: string
  aiApiKeyEncrypted?: string
  aiCliCommand?: string
  companionSide?: CompanionSide
  companionDocked?: boolean
}

const VALID_PROVIDERS = new Set<BrainAiProvider>(['gemini', 'openai', 'anthropic', 'cli'])

function canEncrypt(): boolean {
  try {
    return Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable())
  } catch {
    return false
  }
}

function decryptKey(stored: StoredBrainConfig): string {
  if (typeof stored.aiApiKeyEncrypted === 'string' && stored.aiApiKeyEncrypted) {
    try {
      if (canEncrypt()) {
        return safeStorage.decryptString(Buffer.from(stored.aiApiKeyEncrypted, 'base64'))
      }
    } catch {
      return ''
    }
  }
  return typeof stored.aiApiKey === 'string' ? stored.aiApiKey : ''
}

function defaultBrainConfig(vaultPath: string): FullBrainConfig {
  return {
    vaultPath,
    syncWeeklyTasks: true,
    aiProvider: 'gemini',
    aiModel: '',
    aiApiKey: '',
    aiCliCommand: '',
    companionSide: 'right',
    companionDocked: true
  }
}

export async function readBrainConfigFull(userDataPath: string): Promise<FullBrainConfig> {
  const configPath = join(userDataPath, CONFIG_FILE)
  try {
    const raw = JSON.parse(await readFile(configPath, 'utf8')) as StoredBrainConfig
    const provider = raw.aiProvider && VALID_PROVIDERS.has(raw.aiProvider) ? raw.aiProvider : 'gemini'
    const side: CompanionSide = raw.companionSide === 'left' ? 'left' : 'right'
    return {
      vaultPath: typeof raw.vaultPath === 'string' ? raw.vaultPath : '',
      syncWeeklyTasks: raw.syncWeeklyTasks ?? true,
      aiProvider: provider,
      aiModel: typeof raw.aiModel === 'string' ? raw.aiModel : '',
      aiApiKey: decryptKey(raw),
      aiCliCommand: typeof raw.aiCliCommand === 'string' ? raw.aiCliCommand : '',
      companionSide: side,
      companionDocked: raw.companionDocked ?? true
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('Could not read Brain2 config', error)
    }
    const defaultVault =
      process.platform === 'win32' && (await exists(DEFAULT_WINDOWS_VAULT)) ? DEFAULT_WINDOWS_VAULT : ''
    return defaultBrainConfig(defaultVault)
  }
}

async function writeBrainConfigFull(userDataPath: string, config: FullBrainConfig): Promise<void> {
  const configPath = join(userDataPath, CONFIG_FILE)
  const tempPath = `${configPath}.tmp`
  const toStore: StoredBrainConfig = {
    vaultPath: config.vaultPath,
    syncWeeklyTasks: config.syncWeeklyTasks,
    aiProvider: config.aiProvider,
    aiModel: config.aiModel,
    aiCliCommand: config.aiCliCommand,
    companionSide: config.companionSide,
    companionDocked: config.companionDocked
  }
  if (config.aiApiKey) {
    if (canEncrypt()) {
      toStore.aiApiKeyEncrypted = safeStorage.encryptString(config.aiApiKey).toString('base64')
    } else {
      toStore.aiApiKey = config.aiApiKey
    }
  }
  await mkdir(userDataPath, { recursive: true })
  await writeFile(tempPath, JSON.stringify(toStore, null, 2), 'utf8')
  await rename(tempPath, configPath)
}

async function discoverProjects(vaultPath: string): Promise<string[]> {
  const projectsDir = join(vaultPath, '01_Projects')
  try {
    const entries = await readdir(projectsDir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

async function readRecentCaptures(vaultPath: string, limit = 6): Promise<BrainCaptureRecord[]> {
  const logPath = join(vaultPath, '_meta', 'capture-log.md')
  try {
    const content = await readFile(logPath, 'utf8')
    const rows: BrainCaptureRecord[] = []
    for (const line of content.split(/\r?\n/)) {
      if (!line.startsWith('|')) continue
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim())
      if (cells.length < 5 || cells[0] === 'Timestamp' || /^-+$/.test(cells[0])) continue
      const [createdAt, section, projectCell, title, noteCell] = cells
      const pathMatch = noteCell.match(/\[\[([^\]|]+)/)
      const relativePath = pathMatch ? `${pathMatch[1]}.md` : ''
      if (!relativePath) continue
      const cleanProject = projectCell.replace(/^\[\[|\]\]$/g, '').trim()
      rows.push({
        createdAt,
        section: section as BrainTargetSection,
        project: cleanProject && cleanProject !== '—' ? cleanProject : undefined,
        title,
        relativePath,
        tags: []
      })
    }
    return rows.slice(-limit).reverse()
  } catch {
    return []
  }
}

async function appendCaptureLog(vaultPath: string, record: BrainCaptureRecord): Promise<void> {
  const metaDir = join(vaultPath, '_meta')
  const logPath = join(metaDir, 'capture-log.md')
  await mkdir(metaDir, { recursive: true })

  let existing = ''
  try {
    existing = await readFile(logPath, 'utf8')
  } catch {
    existing = [
      '---',
      'type: playbook',
      'status: active',
      'source: dashboard',
      'projects: ["[[Dashboard]]"]',
      'tags: [meta, capture-log]',
      `created: ${record.createdAt.slice(0, 10)}`,
      `updated: ${record.createdAt.slice(0, 10)}`,
      '---',
      '',
      '# Capture Log',
      '',
      '| Timestamp | Section | Project | Title | Note |',
      '|---|---|---|---|---|',
      ''
    ].join('\n')
  }

  const safeTitle = record.title.replace(/\|/g, '\\|')
  const wikiTarget = toPosix(record.relativePath).replace(/\.md$/i, '')
  const projectCell = record.project ? `[[${record.project}]]` : '—'
  const row = `| ${record.createdAt} | ${record.section} | ${projectCell} | ${safeTitle} | [[${wikiTarget}\\|Open]] |`
  const next = `${existing.trimEnd()}\n${row}\n`
  await writeFile(logPath, next, 'utf8')
}

async function pickAvailableNotePath(vaultPath: string, folder: string, baseName: string): Promise<string> {
  const folderAbs = resolveSafeVaultPath(vaultPath, folder)
  await mkdir(folderAbs, { recursive: true })
  for (let suffix = 1; suffix < 100; suffix += 1) {
    const fileName = suffix === 1 ? `${baseName}.md` : `${baseName}-${suffix}.md`
    const rel = toPosix(join(folder, fileName))
    const abs = resolveSafeVaultPath(vaultPath, rel)
    if (!(await exists(abs))) return rel
  }
  throw new Error('Could not find an available filename in the Brain2 vault.')
}

export async function getBrainStatus(userDataPath: string): Promise<BrainVaultStatus> {
  const config = await readBrainConfigFull(userDataPath)
  const configured = Boolean(config.vaultPath.trim())
  const vaultExists = configured && (await exists(config.vaultPath))
  const { weekKey } = isoWeekRange()
  const weeklyLogFile = `05_Logs/Weekly/${weekKey}.md`

  if (!vaultExists) {
    return {
      configured,
      exists: false,
      vaultPath: config.vaultPath,
      syncWeeklyTasks: config.syncWeeklyTasks,
      projects: [],
      recentCaptures: [],
      weeklyLogFile,
      aiProvider: config.aiProvider,
      aiModel: config.aiModel,
      hasApiKey: Boolean(config.aiApiKey),
      aiCliCommand: config.aiCliCommand
    }
  }

  const [projects, recentCaptures] = await Promise.all([
    discoverProjects(config.vaultPath),
    readRecentCaptures(config.vaultPath)
  ])

  return {
    configured: true,
    exists: true,
    vaultPath: config.vaultPath,
    syncWeeklyTasks: config.syncWeeklyTasks,
    projects,
    recentCaptures,
    weeklyLogFile,
    aiProvider: config.aiProvider,
    aiModel: config.aiModel,
    hasApiKey: Boolean(config.aiApiKey),
    aiCliCommand: config.aiCliCommand
  }
}

export async function setBrainConfig(
  userDataPath: string,
  patch: Partial<BrainConfig>
): Promise<BrainVaultStatus> {
  const current = await readBrainConfigFull(userDataPath)
  const nextProvider =
    patch.aiProvider && VALID_PROVIDERS.has(patch.aiProvider) ? patch.aiProvider : current.aiProvider
  const next: FullBrainConfig = {
    vaultPath: typeof patch.vaultPath === 'string' ? patch.vaultPath.trim() : current.vaultPath,
    syncWeeklyTasks:
      typeof patch.syncWeeklyTasks === 'boolean' ? patch.syncWeeklyTasks : current.syncWeeklyTasks,
    aiProvider: nextProvider,
    aiModel: typeof patch.aiModel === 'string' ? patch.aiModel.trim() : current.aiModel,
    aiApiKey: typeof patch.aiApiKey === 'string' ? patch.aiApiKey.trim() : current.aiApiKey,
    aiCliCommand: typeof patch.aiCliCommand === 'string' ? patch.aiCliCommand.trim() : current.aiCliCommand,
    companionSide: patch.companionSide === 'left' || patch.companionSide === 'right' ? patch.companionSide : current.companionSide,
    companionDocked: typeof patch.companionDocked === 'boolean' ? patch.companionDocked : current.companionDocked
  }
  await writeBrainConfigFull(userDataPath, next)
  return getBrainStatus(userDataPath)
}

export async function captureToBrain(
  userDataPath: string,
  input: BrainCaptureInput,
  now = new Date()
): Promise<BrainCaptureResult> {
  if (!input.text?.trim()) {
    return { ok: false, error: 'Write an idea, note, or link first.' }
  }

  const config = await readBrainConfigFull(userDataPath)
  if (!config.vaultPath || !(await exists(config.vaultPath))) {
    return { ok: false, error: 'Brain2 vault folder was not found. Pick it in Settings.' }
  }

  const projects = await discoverProjects(config.vaultPath)
  const classified = classifyBrainCapture(input, projects)
  const markdown = formatBrainMarkdown(classified, input, now)
  const baseName = `${toDateKey(now)}-${slugifyTitle(classified.title)}`
  const relativePath = await pickAvailableNotePath(config.vaultPath, classified.folder, baseName)
  const targetAbs = resolveSafeVaultPath(config.vaultPath, relativePath)

  await writeFile(targetAbs, markdown, 'utf8')

  const record: BrainCaptureRecord = {
    title: classified.title,
    section: classified.section,
    relativePath,
    project: classified.projects[0],
    tags: classified.tags,
    createdAt: now.toISOString().slice(0, 16).replace('T', ' ')
  }
  await appendCaptureLog(config.vaultPath, record)
  return { ok: true, record }
}

export async function createBrainProject(
  userDataPath: string,
  rawName: string,
  now = new Date()
): Promise<BrainCreateProjectResult> {
  const projectName = sanitizeProjectName(rawName)
  if (!projectName) {
    return { ok: false, error: 'Enter a project name.' }
  }

  const config = await readBrainConfigFull(userDataPath)
  if (!config.vaultPath || !(await exists(config.vaultPath))) {
    return { ok: false, error: 'Brain2 vault folder was not found. Pick it in Settings.' }
  }

  const existingProjects = await discoverProjects(config.vaultPath)
  const existing = existingProjects.find((p) => p.toLowerCase() === projectName.toLowerCase())
  if (existing) {
    return {
      ok: true,
      project: existing,
      created: false,
      status: await getBrainStatus(userDataPath)
    }
  }

  const projectDirRel = `01_Projects/${projectName}`
  const overviewRel = `${projectDirRel}/overview.md`
  const projectDirAbs = resolveSafeVaultPath(config.vaultPath, projectDirRel)
  const overviewAbs = resolveSafeVaultPath(config.vaultPath, overviewRel)
  await mkdir(projectDirAbs, { recursive: true })
  await writeFile(overviewAbs, formatProjectOverviewMarkdown(projectName, now), 'utf8')

  const indexPath = join(config.vaultPath, '01_Projects', 'index.md')
  if (await exists(indexPath)) {
    try {
      const indexContent = await readFile(indexPath, 'utf8')
      const linkNeedle = `01_Projects/${projectName}/overview`
      if (!indexContent.includes(linkNeedle)) {
        const row = `| [[${linkNeedle}\\|${projectName}]] | New project idea | — | In Progress |`
        await writeFile(indexPath, `${indexContent.trimEnd()}\n${row}\n`, 'utf8')
      }
    } catch (error) {
      console.error('Could not update 01_Projects/index.md', error)
    }
  }

  return {
    ok: true,
    project: projectName,
    created: true,
    status: await getBrainStatus(userDataPath)
  }
}

export async function syncWeeklyTasksToBrain(
  userDataPath: string,
  tasks: Task[],
  referenceDate?: string,
  now = new Date()
): Promise<BrainWeeklySyncResult> {
  const config = await readBrainConfigFull(userDataPath)
  if (!config.vaultPath || !(await exists(config.vaultPath))) {
    return { ok: false, count: 0, error: 'Brain2 vault folder was not found.' }
  }

  const { weekKey, start, end, count, block } = buildWeeklyTasksSection(tasks, referenceDate)
  const relativePath = `05_Logs/Weekly/${weekKey}.md`
  const targetAbs = resolveSafeVaultPath(config.vaultPath, relativePath)
  await mkdir(join(config.vaultPath, '05_Logs', 'Weekly'), { recursive: true })

  let existing: string | null = null
  try {
    existing = await readFile(targetAbs, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  const nextContent = mergeWeeklyLogContent(existing, weekKey, { start, end }, block, now)
  if (nextContent !== existing) {
    await writeFile(targetAbs, nextContent, 'utf8')
  }

  return { ok: true, relativePath, count }
}

export async function openBrainNote(userDataPath: string, relativePath: string): Promise<boolean> {
  const config = await readBrainConfigFull(userDataPath)
  if (!config.vaultPath || !(await exists(config.vaultPath))) return false
  try {
    const safeAbs = resolveSafeVaultPath(config.vaultPath, relativePath)
    if (!(await exists(safeAbs))) return false
    const vaultName = basename(resolve(config.vaultPath))
    const fileParam = toPosix(relativePath).replace(/\.md$/i, '')
    const url = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(fileParam)}`
    await shell.openExternal(url)
    return true
  } catch (error) {
    console.error('Could not open Brain2 note in Obsidian', error)
    return false
  }
}
