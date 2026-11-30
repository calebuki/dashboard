import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, FolderOpen, Plus, RefreshCw, X } from 'lucide-react'
import type { BrainCaptureInput, BrainSection, BrainVaultStatus } from '../types'
import { classifyBrainCapture, extractUrls, isTwitterUrl } from '../lib/brain'
import { Chip, Collapse, Sheet, SheetHead } from './primitives'

const sections: { value: BrainSection; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'idea', label: 'Idea' },
  { value: 'design', label: 'Design' },
  { value: 'inspiration', label: 'Twitter' },
  { value: 'project', label: 'Project' },
  { value: 'inbox', label: 'Inbox' }
]

export function BrainSheet({
  open,
  status,
  prefill,
  onClose,
  onCapture,
  onCreateProject,
  onPickVault,
  onSyncWeekly,
  onOpenNote
}: {
  open: boolean
  status: BrainVaultStatus | null
  prefill?: string
  onClose: () => void
  onCapture: (input: BrainCaptureInput) => Promise<boolean>
  onCreateProject: (name: string) => Promise<string | null>
  onPickVault: () => Promise<void>
  onSyncWeekly: () => Promise<void>
  onOpenNote: (relativePath: string) => void
}) {
  const [text, setText] = useState('')
  const [why, setWhy] = useState('')
  const [whyOpen, setWhyOpen] = useState(false)
  const [section, setSection] = useState<BrainSection>('auto')
  const [project, setProject] = useState<string>('')
  const [addingProject, setAddingProject] = useState(false)
  const [newProjectName, setNewProjectName] = useState('')
  const [creatingProject, setCreatingProject] = useState(false)
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const projectInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setText(prefill ?? '')
    setWhy('')
    setWhyOpen(false)
    setSection('auto')
    setProject('')
    setAddingProject(false)
    setNewProjectName('')
    const id = window.setTimeout(() => inputRef.current?.focus(), 60)
    return () => clearTimeout(id)
  }, [open, prefill])

  useEffect(() => {
    if (!addingProject) return
    const id = window.setTimeout(() => projectInputRef.current?.focus(), 40)
    return () => clearTimeout(id)
  }, [addingProject])

  const submitNewProject = async () => {
    const trimmed = newProjectName.trim()
    if (!trimmed || creatingProject) return
    setCreatingProject(true)
    try {
      const created = await onCreateProject(trimmed)
      if (created) {
        setProject(created)
        setNewProjectName('')
        setAddingProject(false)
      }
    } finally {
      setCreatingProject(false)
    }
  }

  const projects = status?.projects ?? []
  const hasUrl = useMemo(() => extractUrls(text).length > 0, [text])
  const hasTwitterUrl = useMemo(() => extractUrls(text).some(isTwitterUrl), [text])

  const preview = useMemo(() => {
    if (!text.trim()) return null
    return classifyBrainCapture(
      {
        text,
        section,
        project: project || undefined,
        why
      },
      projects
    )
  }, [text, section, project, why, projects])

  const canSave = Boolean(status?.exists && text.trim() && !saving)
  const mod = window.dashboard.platform === 'darwin' ? '⌘↵' : 'Ctrl+Enter'

  const submit = async () => {
    if (!canSave) {
      inputRef.current?.focus()
      return
    }
    setSaving(true)
    try {
      const ok = await onCapture({
        text: text.trim(),
        section,
        project: project || undefined,
        why: why.trim() || undefined
      })
      if (ok) {
        setText('')
        setWhy('')
        onClose()
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} label="Capture to Brain2" className="brain-sheet">
      <form
        className="composer-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void submit()
          }
        }}
      >
        <SheetHead title="Capture to Brain2" onClose={onClose} />

        {!status?.exists ? (
          <div className="brain-vault-missing">
            <p>
              {status?.vaultPath
                ? `Vault folder not found at ${status.vaultPath}.`
                : 'Choose your Obsidian Brain2 vault folder to save notes directly.'}
            </p>
            <button type="button" className="soft-button sm" onClick={() => void onPickVault()}>
              <FolderOpen size={15} /> Choose vault folder
            </button>
          </div>
        ) : (
          <>
            <section className="field-block">
              <textarea
                ref={inputRef}
                className="notes brain-input"
                rows={4}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Idea, design note, or X link (use #Sapling, #design, or paste a URL)"
                aria-label="Brain2 capture"
              />

              {(whyOpen || hasTwitterUrl || hasUrl) ? (
                <input
                  className="field-input brain-why"
                  value={why}
                  onChange={(event) => setWhy(event.target.value)}
                  placeholder="Why it matters (optional — helps agents connect this to your apps)"
                  aria-label="Why it matters"
                />
              ) : (
                <button type="button" className="ghost-button sm add-note" onClick={() => setWhyOpen(true)}>
                  <Plus size={15} /> Add context
                </button>
              )}
            </section>

            {preview && (
              <div className="composer-summary brain-route" aria-live="polite">
                <strong>{preview.folder}/</strong>
                <small>
                  <span>{preview.reason}</span>
                  {preview.projects.length > 0 && <b>[[{preview.projects[0]}]]</b>}
                  {preview.tags.map((tag) => (
                    <b key={tag}>#{tag}</b>
                  ))}
                </small>
              </div>
            )}

            <section className="field-block">
              <span className="field-label">Section</span>
              <div className="chip-row">
                {sections.map((item) => (
                  <Chip key={item.value} active={section === item.value} onClick={() => setSection(item.value)}>
                    {item.label}
                  </Chip>
                ))}
              </div>
            </section>

            <section className="field-block">
              <span className="field-label">Project</span>
              <div className="chip-row">
                <Chip active={project === ''} onClick={() => setProject('')}>
                  Auto
                </Chip>
                {projects.map((name) => (
                  <Chip
                    key={name}
                    active={project === name}
                    onClick={() => setProject(project === name ? '' : name)}
                  >
                    {name}
                  </Chip>
                ))}
                <Chip
                  className="brain-add-project"
                  active={addingProject}
                  title="New project"
                  onClick={() => setAddingProject((v) => !v)}
                >
                  <Plus size={14} /> New
                </Chip>
              </div>
              <Collapse open={addingProject}>
                <div className="brain-new-project">
                  <input
                    ref={projectInputRef}
                    className="field-input"
                    value={newProjectName}
                    onChange={(event) => setNewProjectName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        event.stopPropagation()
                        void submitNewProject()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        setAddingProject(false)
                        setNewProjectName('')
                      }
                    }}
                    placeholder="Project name"
                    aria-label="New project name"
                  />
                  <button
                    type="button"
                    className="soft-button sm"
                    disabled={!newProjectName.trim() || creatingProject}
                    onClick={() => void submitNewProject()}
                  >
                    {creatingProject ? 'Adding' : 'Add'}
                  </button>
                  <button
                    type="button"
                    className="icon-button subtle"
                    aria-label="Cancel new project"
                    onClick={() => {
                      setAddingProject(false)
                      setNewProjectName('')
                    }}
                  >
                    <X size={15} />
                  </button>
                </div>
              </Collapse>
            </section>

            {status.recentCaptures.length > 0 && (
              <section className="field-block brain-recent">
                <span className="field-label">Recent</span>
                <div className="brain-recent-list">
                  {status.recentCaptures.slice(0, 5).map((item) => (
                    <button
                      type="button"
                      key={`${item.createdAt}-${item.relativePath}`}
                      className="brain-recent-row"
                      onClick={() => onOpenNote(item.relativePath)}
                    >
                      <span className="brain-recent-title">{item.title}</span>
                      <small>
                        {item.section}
                        {item.project ? ` · ${item.project}` : ''}
                      </small>
                      <ArrowUpRight size={14} aria-hidden />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        <footer className="composer-actions brain-footer">
          {status?.exists && (
            <button
              type="button"
              className="soft-button sm"
              disabled={syncing}
              onClick={() => {
                setSyncing(true)
                void onSyncWeekly().finally(() => setSyncing(false))
              }}
            >
              <RefreshCw size={14} className={syncing ? 'spin' : undefined} />
              Sync week
            </button>
          )}
          <button type="button" className="ghost-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={!canSave}>
            {saving ? 'Saving' : 'Save'}
            <kbd>{mod}</kbd>
          </button>
        </footer>
      </form>
    </Sheet>
  )
}
