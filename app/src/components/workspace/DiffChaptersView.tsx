import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { groupDiffIntoChapters } from '@/utils/diffChapters'
import { t } from '@/utils/i18n'

interface DiffFileSummary {
  path: string
  added?: number
  removed?: number
}

interface DiffChaptersViewProps {
  files: DiffFileSummary[]
  onSelectFile?: (filePath: string) => void
}

export default function DiffChaptersView({ files, onSelectFile }: DiffChaptersViewProps) {
  const chapters = groupDiffIntoChapters(files)
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})

  if (chapters.length === 0) return null

  return (
    <div className="space-y-2">
      {chapters.map((ch) => {
        const isOpen = openIds[ch.id] !== undefined ? openIds[ch.id] : !ch.generated
        const title = ch.generated ? t('diff.chapter.generated', 'Generated & Lockfiles') : ch.title
        return (
          <div
            key={ch.id}
            className="rounded-[6px] border overflow-hidden"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-primary)' }}
          >
            <button
              type="button"
              onClick={() => setOpenIds((prev) => ({ ...prev, [ch.id]: !isOpen }))}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none cursor-pointer"
              aria-expanded={isOpen}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span className="font-mono truncate" style={{ color: 'var(--text-primary)' }}>{title}</span>
                <span
                  className="px-1 py-0.2 rounded border text-[10px] uppercase font-mono shrink-0"
                  style={{ borderColor: 'var(--border)', color: ch.risk === 'high' ? 'var(--accent)' : 'var(--text-muted)' }}
                >
                  {ch.risk}
                </span>
              </span>
              <span className="font-mono tabular-nums text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                +{ch.totalAdded} -{ch.totalRemoved} ({ch.files.length})
              </span>
            </button>
            {isOpen && (
              <div className="border-t divide-y" style={{ borderColor: 'var(--border)' }}>
                {ch.files.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => onSelectFile?.(f.path)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-1 text-[11px] font-mono text-left hover:bg-[var(--bg-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-colors duration-[var(--dur-fast)] motion-reduce:transition-none cursor-pointer"
                    style={{ color: 'var(--text-secondary)', borderColor: 'var(--border)' }}
                  >
                    <span className="truncate">{f.path}</span>
                    <span className="tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                      +{f.added || 0} -{f.removed || 0}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
