import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Task } from '../../src/types'

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn(async () => undefined) }
}))

const {
  captureToBrain,
  createBrainProject,
  getBrainStatus,
  resolveSafeVaultPath,
  setBrainConfig,
  syncWeeklyTasksToBrain
} = await import('./brain')

describe('electron brain vault integration', () => {
  it('captures sorted notes, avoids filename collisions, and updates capture-log.md', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain2-test-'))
    const userData = join(root, 'userData')
    const vault = join(root, 'Brain2')
    await mkdir(join(vault, '01_Projects', 'Sapling'), { recursive: true })
    await mkdir(join(vault, '01_Projects', 'Crumbs'), { recursive: true })

    await setBrainConfig(userData, { vaultPath: vault, syncWeeklyTasks: true })
    const status = await getBrainStatus(userData)
    expect(status.exists).toBe(true)
    expect(status.projects).toEqual(['Crumbs', 'Sapling'])

    const now = new Date(2026, 10, 29, 14, 30)
    const first = await captureToBrain(
      userData,
      { text: 'Add mini-lessons to Lilla Ö in Sapling' },
      now
    )
    expect(first.ok).toBe(true)
    expect(first.record?.relativePath).toBe('04_Ideas/manual/2026-11-29-add-mini-lessons-to-lilla-o-in-sapling.md')

    const second = await captureToBrain(
      userData,
      { text: 'Add mini-lessons to Lilla Ö in Sapling' },
      now
    )
    expect(second.ok).toBe(true)
    expect(second.record?.relativePath).toBe(
      '04_Ideas/manual/2026-11-29-add-mini-lessons-to-lilla-o-in-sapling-2.md'
    )

    const logContent = await readFile(join(vault, '_meta', 'capture-log.md'), 'utf8')
    expect(logContent).toContain('[[Sapling]]')
    expect(logContent).toContain('04_Ideas/manual/2026-11-29-add-mini-lessons-to-lilla-o-in-sapling')

    const updatedStatus = await getBrainStatus(userData)
    expect(updatedStatus.recentCaptures).toHaveLength(2)
  })

  it('syncs weekly completed tasks to 05_Logs/Weekly and blocks path traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain2-weekly-'))
    const userData = join(root, 'userData')
    const vault = join(root, 'Brain2')
    await mkdir(vault, { recursive: true })
    await setBrainConfig(userData, { vaultPath: vault, syncWeeklyTasks: true })

    const tasks: Task[] = [
      {
        id: 't-1',
        title: 'Publish Dashboard Brain2 update',
        notes: '',
        category: 'work',
        dueDate: '2026-11-29',
        estimateMinutes: 30,
        recurrence: null,
        priority: 1,
        completed: true,
        completedAt: '2026-11-29T19:00:00.000Z',
        completedDates: [],
        rollover: true,
        rolloverCount: 0,
        createdAt: '2026-11-29T10:00:00.000Z',
        updatedAt: '2026-11-29T19:00:00.000Z'
      }
    ]

    const res = await syncWeeklyTasksToBrain(userData, tasks, '2026-11-29', new Date(2026, 10, 29))
    expect(res.ok).toBe(true)
    expect(res.relativePath).toBe('05_Logs/Weekly/2026-W48.md')
    expect(res.count).toBe(1)

    const weeklyFile = await readFile(join(vault, '05_Logs', 'Weekly', '2026-W48.md'), 'utf8')
    expect(weeklyFile).toContain('- [x] Publish Dashboard Brain2 update _(2026-11-29)_')

    expect(() => resolveSafeVaultPath(vault, '../secrets.txt')).toThrow()
  })

  it('creates a new project folder with overview.md and updates 01_Projects/index.md', async () => {
    const root = await mkdtemp(join(tmpdir(), 'brain2-project-'))
    const userData = join(root, 'userData')
    const vault = join(root, 'Brain2')
    await mkdir(join(vault, '01_Projects'), { recursive: true })
    await setBrainConfig(userData, { vaultPath: vault, syncWeeklyTasks: true })

    const created = await createBrainProject(userData, 'Sound Drop', new Date(2026, 10, 29))
    expect(created.ok).toBe(true)
    expect(created.created).toBe(true)
    expect(created.project).toBe('Sound-Drop')
    expect(created.status?.projects).toContain('Sound-Drop')

    const overview = await readFile(join(vault, '01_Projects', 'Sound-Drop', 'overview.md'), 'utf8')
    expect(overview).toContain('# Sound-Drop')

    // Case-insensitive duplicate returns existing project without overwriting
    const duplicate = await createBrainProject(userData, 'sound-drop', new Date(2026, 10, 29))
    expect(duplicate.ok).toBe(true)
    expect(duplicate.created).toBe(false)
    expect(duplicate.project).toBe('Sound-Drop')
  })
})
