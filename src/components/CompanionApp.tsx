import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from 'react'
import { MotionConfig } from 'motion/react'
import {
  Archive,
  ArrowLeftRight,
  ArrowUpRight,
  Copy,
  FolderOpen,
  Link2,
  Plus,
  RefreshCw,
  Star,
  Unlink2,
  X
} from 'lucide-react'
import type {
  BrainBriefingData,
  BrainIdeaItem,
  BrainIdeaProvenance,
  BrainVaultStatus,
  CompanionWindowState,
  PromoteTaskInput
} from '../types'
import { projectRouteColor } from '../lib/briefing'
import { Chip, EmptyNote, Segmented } from './primitives'
import { Toast, type ToastMessage } from './Toast'
import { cn } from '@/lib/utils'

type IdeaFilter = 'all' | BrainIdeaProvenance

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

function formatRelativeAge(iso?: string): string {
  if (!iso) return 'Vault live'
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return iso
  const diffMin = Math.max(0, Math.round((Date.now() - parsed) / 60_000))
  if (diffMin < 1) return 'Updated just now'
  if (diffMin < 60) return `Updated ${diffMin}m ago`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `Updated ${diffHr}h ago`
  const diffDay = Math.round(diffHr / 24)
  return `Updated ${diffDay}d ago`
}

export function CompanionApp() {
  const [briefing, setBriefing] = useState<BrainBriefingData | null>(null)
  const [brainStatus, setBrainStatus] = useState<BrainVaultStatus | null>(null)
  const [companion, setCompanion] = useState<CompanionWindowState>({
    open: true,
    docked: true,
    side: 'right'
  })
  const [projectFilter, setProjectFilter] = useState<string>('all')
  const [ideaFilter, setIdeaFilter] = useState<IdeaFilter>('all')
  const [refreshing, setRefreshing] = useState(false)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastMessage | null>(null)
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    darkQuery().matches ? 'dark' : 'light'
  )

  const showToast = useCallback((text: string) => setToast({ id: Date.now(), text }), [])
  const dismissToast = useCallback(() => setToast(null), [])

  const loadAll = useCallback(async () => {
    const [nextBriefing, nextStatus, nextCompanion] = await Promise.all([
      window.dashboard.getBrainBriefing(),
      window.dashboard.getBrainStatus(),
      window.dashboard.getCompanionState()
    ])
    setBriefing(nextBriefing)
    setBrainStatus(nextStatus)
    setCompanion(nextCompanion)
  }, [])

  useEffect(() => {
    document.documentElement.classList.add(`platform-${window.dashboard.platform}`)
    void window.dashboard.loadState().then((stored) => {
      const pref = stored?.settings.theme ?? 'system'
      return window.dashboard.setTheme(pref).then(setResolvedTheme)
    })
    void loadAll()

    const offCompanion = window.dashboard.onCompanionState(setCompanion)
    const offBriefing = window.dashboard.onBriefingUpdated(() => void loadAll())
    const offTheme = window.dashboard.onThemeChanged(setResolvedTheme)
    const onFocus = () => void loadAll()
    window.addEventListener('focus', onFocus)

    return () => {
      offCompanion()
      offBriefing()
      offTheme()
      window.removeEventListener('focus', onFocus)
    }
  }, [loadAll])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = resolvedTheme
    root.classList.toggle('dark', resolvedTheme === 'dark')
  }, [resolvedTheme])

  const projects = useMemo(() => {
    const set = new Set<string>(briefing?.projects ?? [])
    for (const item of briefing?.focusNext ?? []) if (item.project) set.add(item.project)
    for (const idea of briefing?.ideas ?? []) for (const p of idea.projects) set.add(p)
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [briefing])

  const matchesProject = useCallback(
    (project?: string, many?: string[]) => {
      if (projectFilter === 'all') return true
      if (project && project.toLowerCase() === projectFilter.toLowerCase()) return true
      return Boolean(many?.some((p) => p.toLowerCase() === projectFilter.toLowerCase()))
    },
    [projectFilter]
  )

  const focusNext = useMemo(
    () => (briefing?.focusNext ?? []).filter((item) => matchesProject(item.project)),
    [briefing, matchesProject]
  )

  const recentlyCompleted = useMemo(
    () => (briefing?.recentlyCompleted ?? []).filter((item) => matchesProject(item.project)),
    [briefing, matchesProject]
  )

  const ideas = useMemo(
    () =>
      (briefing?.ideas ?? []).filter(
        (idea) =>
          (ideaFilter === 'all' || idea.provenance === ideaFilter) &&
          matchesProject(undefined, idea.projects)
      ),
    [briefing, ideaFilter, matchesProject]
  )

  const agentCount = useMemo(
    () => (briefing?.ideas ?? []).filter((i) => i.provenance === 'agent').length,
    [briefing]
  )
  const userCount = useMemo(
    () => (briefing?.ideas ?? []).filter((i) => i.provenance === 'user').length,
    [briefing]
  )

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      const result = await window.dashboard.refreshBrainBriefing()
      if (!result.ok) {
        showToast(result.error ?? 'Could not refresh AI briefing.')
        return
      }
      if (result.briefing) setBriefing(result.briefing)
      showToast(result.providerLabel ? `Updated via ${result.providerLabel}` : 'Briefing updated')
    } finally {
      setRefreshing(false)
    }
  }

  const handleCopyPrompt = async () => {
    const res = await window.dashboard.copyBrainBriefingPrompt()
    showToast(res.ok ? 'Copied briefing prompt' : (res.error ?? 'Could not copy prompt.'))
  }

  const handlePromote = async (input: PromoteTaskInput) => {
    const ok = await window.dashboard.promoteBrainItemToTask(input)
    showToast(ok ? 'Added to Today' : 'Dashboard window is unavailable.')
  }

  const handleIdeaStatus = async (
    idea: BrainIdeaItem,
    nextStatus: 'shortlisted' | 'seed' | 'proposed' | 'archived'
  ) => {
    if (busyPath) return
    setBusyPath(idea.relativePath)
    try {
      const res = await window.dashboard.updateBrainIdeaStatus(idea.relativePath, nextStatus)
      if (!res.ok) {
        showToast(res.error ?? 'Could not update idea.')
        return
      }
      if (res.briefing) setBriefing(res.briefing)
      if (nextStatus === 'archived') showToast('Archived in Brain2')
      else if (nextStatus === 'shortlisted') showToast('Shortlisted')
      else showToast('Removed from shortlist')
    } finally {
      setBusyPath(null)
    }
  }

  const mac = window.dashboard.platform === 'darwin'
  const attention = briefing?.attention
  const hasAttention = Boolean(
    attention && (attention.inboxCount > 0 || attention.inspirationCount > 0 || attention.staleProjects.length > 0)
  )

  return (
    <MotionConfig reducedMotion="user">
      <main className="companion-shell">
        <header className="title-bar companion-title-bar">
          <span className="wordmark companion-wordmark">
            brief
            <span aria-hidden className="wordmark-stop" />
          </span>
          <span className="companion-freshness tabular" title={briefing?.generatedBy ?? 'Brain2'}>
            {formatRelativeAge(briefing?.generatedAt)}
          </span>
          <div className="window-actions">
            <button
              type="button"
              aria-label="Refresh AI briefing"
              title={
                brainStatus
                  ? `Refresh AI briefing (${brainStatus.aiProvider})`
                  : 'Refresh AI briefing'
              }
              disabled={refreshing}
              onClick={() => void handleRefresh()}
            >
              <RefreshCw size={15} className={refreshing ? 'spin' : undefined} />
            </button>
            <button
              type="button"
              aria-label="Copy briefing prompt"
              title="Copy prompt for an agent"
              onClick={() => void handleCopyPrompt()}
            >
              <Copy size={15} />
            </button>
            {companion.docked && (
              <button
                type="button"
                aria-label="Flip docked side"
                title={`Dock on ${companion.side === 'right' ? 'left' : 'right'} side`}
                onClick={() =>
                  void window.dashboard.setCompanionSide(companion.side === 'right' ? 'left' : 'right')
                }
              >
                <ArrowLeftRight size={15} />
              </button>
            )}
            <button
              type="button"
              aria-label={companion.docked ? 'Detach window' : 'Dock beside Dashboard'}
              aria-pressed={!companion.docked}
              title={companion.docked ? 'Detach to float freely' : 'Re-dock beside Dashboard'}
              className={!companion.docked ? 'active' : ''}
              onClick={() => void window.dashboard.setCompanionDocked(!companion.docked)}
            >
              {companion.docked ? <Link2 size={15} /> : <Unlink2 size={15} />}
            </button>
            {!mac && (
              <button
                type="button"
                className="close"
                aria-label="Close briefing"
                title="Close briefing"
                onClick={() => void window.dashboard.toggleCompanion(false)}
              >
                <X size={15} />
              </button>
            )}
          </div>
        </header>

        <div className="companion-scroll">
          {!briefing ? (
            <div className="loading-shell" role="status" aria-label="Loading briefing">
              <span className="loading-line" aria-hidden>
                <span />
                <i />
                <span />
              </span>
            </div>
          ) : !briefing.vaultExists ? (
            <div className="brain-vault-missing">
              <p>
                {briefing.vaultPath
                  ? `Vault folder not found at ${briefing.vaultPath}.`
                  : 'Choose your Obsidian Brain2 vault folder to view AI briefings.'}
              </p>
              <button
                type="button"
                className="soft-button sm"
                onClick={() =>
                  void window.dashboard.pickBrainVault().then(() => void loadAll())
                }
              >
                <FolderOpen size={15} /> Choose vault folder
              </button>
            </div>
          ) : (
            <>
              {hasAttention && attention && (
                <div className="companion-attention tabular" aria-label="Vault attention">
                  {attention.inboxCount > 0 && (
                    <button
                      type="button"
                      className="attention-pill"
                      onClick={() => void window.dashboard.openBrainNote('00_Inbox/README.md')}
                    >
                      {attention.inboxCount} in Inbox
                    </button>
                  )}
                  {attention.inspirationCount > 0 && (
                    <button
                      type="button"
                      className="attention-pill"
                      onClick={() => void window.dashboard.openBrainNote('03_Inspiration/index.md')}
                    >
                      {attention.inspirationCount} saved inspo
                    </button>
                  )}
                  {attention.staleProjects.map((stale) => (
                    <button
                      type="button"
                      key={stale.name}
                      className="attention-pill warn"
                      onClick={() => void window.dashboard.openBrainNote(stale.relativePath)}
                    >
                      {stale.name} quiet {stale.daysStale}d
                    </button>
                  ))}
                </div>
              )}

              {projects.length > 0 && (
                <div className="companion-projects chip-row" role="group" aria-label="Filter by project">
                  <Chip active={projectFilter === 'all'} onClick={() => setProjectFilter('all')}>
                    All
                  </Chip>
                  {projects.map((project) => (
                    <Chip
                      key={project}
                      active={projectFilter === project}
                      onClick={() => setProjectFilter(projectFilter === project ? 'all' : project)}
                    >
                      <span
                        className="project-dot"
                        style={{ '--dot-color': projectRouteColor(project) } as CSSProperties}
                        aria-hidden
                      />
                      {project}
                    </Chip>
                  ))}
                </div>
              )}

              <section className="companion-section">
                <div className="companion-section-head">
                  <h2>Focus next</h2>
                  {briefing.generatedBy && (
                    <span className="companion-meta">{briefing.generatedBy}</span>
                  )}
                </div>
                {briefing.summary && <p className="companion-summary">{briefing.summary}</p>}
                {focusNext.length === 0 ? (
                  <EmptyNote>No active focus items for this filter.</EmptyNote>
                ) : (
                  <div className="companion-list">
                    {focusNext.map((item, idx) => (
                      <div key={`${item.project ?? 'all'}-${item.title}-${idx}`} className="companion-row">
                        <div className="companion-row-top">
                          {item.project && (
                            <span className="project-pill">
                              <span
                                className="project-dot"
                                style={{ '--dot-color': projectRouteColor(item.project) } as CSSProperties}
                                aria-hidden
                              />
                              {item.project}
                            </span>
                          )}
                          <div className="companion-row-actions">
                            <button
                              type="button"
                              className="mini-action"
                              title="Add to Today tasks"
                              onClick={() =>
                                void handlePromote({
                                  title: item.project ? `${item.project}: ${item.title}` : item.title,
                                  notes: item.reason,
                                  project: item.project,
                                  relativePath: item.relativePath,
                                  category: 'work'
                                })
                              }
                            >
                              <Plus size={12} /> Today
                            </button>
                            {item.relativePath && (
                              <button
                                type="button"
                                className="mini-action icon-only"
                                title="Open in Obsidian"
                                aria-label="Open in Obsidian"
                                onClick={() => void window.dashboard.openBrainNote(item.relativePath!)}
                              >
                                <ArrowUpRight size={13} />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="companion-row-title">{item.title}</p>
                        {item.reason && <p className="companion-row-sub">{item.reason}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="companion-section">
                <div className="companion-section-head">
                  <h2>Recently done</h2>
                  <button
                    type="button"
                    className="companion-week-link tabular"
                    title="Open weekly log in Obsidian"
                    onClick={() => void window.dashboard.openBrainNote(briefing.weeklyLogPath)}
                  >
                    {briefing.weeklyTaskCount} tasks ·{' '}
                    {briefing.weeklyLogPath.split('/').pop()?.replace(/\.md$/i, '')}
                    <ArrowUpRight size={12} />
                  </button>
                </div>
                {recentlyCompleted.length === 0 ? (
                  <EmptyNote>No recent milestones logged yet.</EmptyNote>
                ) : (
                  <div className="companion-list">
                    {recentlyCompleted.map((item, idx) => (
                      <div key={`${item.project ?? 'done'}-${idx}`} className="companion-row compact">
                        <div className="companion-row-top">
                          {item.project && (
                            <span className="project-pill">
                              <span
                                className="project-dot"
                                style={{ '--dot-color': projectRouteColor(item.project) } as CSSProperties}
                                aria-hidden
                              />
                              {item.project}
                            </span>
                          )}
                          {item.date && <span className="companion-date tabular">{item.date}</span>}
                        </div>
                        <p className="companion-row-title">{item.title}</p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="companion-section">
                <div className="companion-section-head">
                  <h2>Ideas</h2>
                  <Segmented<IdeaFilter>
                    size="sm"
                    label="Filter ideas by source"
                    value={ideaFilter}
                    onChange={(val) => setIdeaFilter(val)}
                    options={[
                      { value: 'all', label: `All (${briefing.ideas.length})` },
                      { value: 'agent', label: `Agent (${agentCount})` },
                      { value: 'user', label: `You (${userCount})` }
                    ]}
                  />
                </div>
                {ideas.length === 0 ? (
                  <EmptyNote>No matching ideas in Brain2.</EmptyNote>
                ) : (
                  <div className="companion-list">
                    {ideas.map((idea) => {
                      const isShortlisted = idea.status === 'shortlisted'
                      const isBusy = busyPath === idea.relativePath
                      return (
                        <div key={idea.relativePath} className="companion-row">
                          <div className="companion-row-top">
                            <span className={cn('provenance-badge', idea.provenance)}>
                              {idea.provenance === 'agent' ? 'Agent' : 'You'}
                            </span>
                            {idea.projects.slice(0, 2).map((proj) => (
                              <span key={proj} className="project-pill">
                                <span
                                  className="project-dot"
                                  style={{ '--dot-color': projectRouteColor(proj) } as CSSProperties}
                                  aria-hidden
                                />
                                {proj}
                              </span>
                            ))}
                            {isShortlisted && <span className="status-pill">Shortlisted</span>}
                          </div>
                          <p className="companion-row-title">{idea.title}</p>
                          {(idea.aiReason || idea.summary) && (
                            <p className="companion-row-sub">{idea.aiReason || idea.summary}</p>
                          )}
                          {idea.inspiredBy && (
                            <p className="companion-row-meta">Inspired by {idea.inspiredBy}</p>
                          )}
                          <div className="companion-idea-actions">
                            <button
                              type="button"
                              className="mini-action"
                              onClick={() =>
                                void handlePromote({
                                  title: idea.projects[0] ? `${idea.projects[0]}: ${idea.title}` : idea.title,
                                  notes: idea.aiReason || idea.summary,
                                  project: idea.projects[0],
                                  relativePath: idea.relativePath,
                                  category: 'work'
                                })
                              }
                            >
                              <Plus size={12} /> Today
                            </button>
                            <button
                              type="button"
                              className={cn('mini-action', isShortlisted && 'active')}
                              disabled={isBusy}
                              onClick={() =>
                                void handleIdeaStatus(
                                  idea,
                                  isShortlisted
                                    ? idea.provenance === 'agent'
                                      ? 'proposed'
                                      : 'seed'
                                    : 'shortlisted'
                                )
                              }
                            >
                              <Star size={12} /> {isShortlisted ? 'Shortlisted' : 'Shortlist'}
                            </button>
                            <button
                              type="button"
                              className="mini-action"
                              disabled={isBusy}
                              title="Archive idea (never deletes)"
                              onClick={() => void handleIdeaStatus(idea, 'archived')}
                            >
                              <Archive size={12} /> Archive
                            </button>
                            <button
                              type="button"
                              className="mini-action icon-only ml-auto"
                              title="Open note in Obsidian"
                              aria-label="Open note in Obsidian"
                              onClick={() => void window.dashboard.openBrainNote(idea.relativePath)}
                            >
                              <ArrowUpRight size={13} />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
        <Toast toast={toast} onDismiss={dismissToast} />
      </main>
    </MotionConfig>
  )
}
