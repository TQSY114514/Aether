import { useState, type ReactNode } from 'react'
import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { PROVIDER_PRESETS } from './providerPresets'
import { buildProviderPayload, isComplete, EMPTY_FORM, presetForChoice, stepAfterImport, type Choice, type Preset, type ProviderForm, type WizardStep } from './wizardLogic'
import { ArrowRight, Check, Download, Shield, X } from 'lucide-react'

const MODES: {
  key: 'plan' | 'act'
  titleKey: string
  fallbackTitle: string
  descKey: string
  fallbackDesc: string
  recommended: boolean
}[] = [
  {
    key: 'plan',
    titleKey: 'onboarding.mode.plan.title',
    fallbackTitle: 'Plan (Read-Only Planning)',
    descKey: 'onboarding.mode.plan.desc',
    fallbackDesc: 'Allows workspace code search, read-only Git, and exploration; blocks file writes and mutating shell commands.',
    recommended: false,
  },
  {
    key: 'act',
    titleKey: 'onboarding.mode.act.title',
    fallbackTitle: 'Act (Default Action Mode)',
    descKey: 'onboarding.mode.act.desc',
    fallbackDesc: 'Auto-runs workspace edits (with pre-write snapshots and one-click diff revert) and tests; prompts only on high-risk actions.',
    recommended: true,
  },
]

// First-screen "how do you want to use Aether?" cards. Each routes to the
// provider step with a preset preselected, or to the template picker.
const CHOICES: { key: Choice }[] = [
  { key: 'chat' },
  { key: 'code' },
  { key: 'compare' },
  { key: 'local' },
]

interface ImportResult {
  created: { providers: number; models: number }
  skipped: string[]
  errors: string[]
}

// Import diagnostics must survive step transitions: a zero-provider import
// routes away from 'choice', so its "nothing found" hint (and any partial
// error list) would otherwise never be seen.
function importDiagnostics(result: ImportResult | null): ReactNode {
  if (!result) return null
  return (
    <>
      {result.created.providers === 0 && (
        <p className="text-[11px] mt-2" style={{ color: 'var(--text-muted)' }}>{t('onboarding.import.none')}</p>
      )}
      {result.errors.length > 0 && (
        <p className="text-[11px] mt-1" style={{ color: 'var(--error)' }}>
          {result.errors.slice(0, 3).join('; ')}
        </p>
      )}
    </>
  )
}

export default function FirstRunWizard({ onDone }: { onDone: () => void }) {
  const addProvider = useStore((s) => s.addProvider)
  const loadProviders = useStore((s) => s.loadProviders)
  const loadModels = useStore((s) => s.loadModels)
  const loadAllModels = useStore((s) => s.loadAllModels)

  const [step, setStep] = useState<WizardStep>('choice')
  const [preset, setPreset] = useState<Preset | null>(null)
  const [form, setForm] = useState<ProviderForm>(EMPTY_FORM)
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const [error, setError] = useState('')
  const [selectedMode, setSelectedMode] = useState<'plan' | 'act'>('act')

  const finish = async (persistMode = false) => {
    if (persistMode) {
      useStore.getState().setAgentMode(selectedMode)
      try { await window.electronAPI.settings.set('default_agent_mode', selectedMode) } catch {}
    }
    try { await window.electronAPI.settings.set('onboarding_done', '1') } catch {}
    onDone()
  }

  const pickPreset = (p: Preset) => {
    setPreset(p)
    setForm({ name: p.name, api_url: p.api_url, api_key: '', api_format: p.api_format })
    setError('')
    setStep('provider')
  }

  // A first-screen choice either jumps to the provider step with a preset
  // preselected, or to the template picker (Compare Models → Arena setup).
  const handleChoice = (choice: Choice) => {
    const p = presetForChoice(choice)
    if (p) pickPreset(p)
    else setStep('template')
  }

  // One-click import from Claude Code / OpenCode. Auto-discovers the standard
  // config paths, creates providers/models via the new IPC, reloads the store
  // (so the App mount gate sees providers), then jumps to the first-session step.
  const runImport = async () => {
    if (importing) return
    setImporting(true)
    setError('')
    try {
      const res = await window.electronAPI.config.importExternal()
      setImportResult(res)
      await loadProviders()
      // Always follow the route the import produced — zero providers falls
      // through to the manual template/provider picker instead of sticking.
      setStep(stepAfterImport(res.created.providers))
    } catch {
      setError(t('onboarding.import_error'))
    } finally {
      setImporting(false)
    }
  }

  const [createdSession, setCreatedSession] = useState(false)

  const saveProvider = async () => {
    if (!preset || busy) return
    setBusy(true)
    setError('')
    try {
      const payload = buildProviderPayload(preset, form)
      await addProvider(payload)
      // The store reloads providers after create; find the fresh row by name.
      const created = [...useStore.getState().providers].reverse().find((p) => p.name === payload.name)
      if (created) {
        // fetch-models now syncs the list server-side (adds new, removes stale,
        // dedupes) — no need to manually add each model here.
        await window.electronAPI.provider.fetchModels(created.id)
        await loadModels(created.id)
        await loadAllModels()
      }
      setStep('first-session')
    } catch {
      setError(t('onboarding.error'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-4" style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}>
      <div className="w-full max-w-lg rounded-lg border p-6" style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border)' }}>
        <div className="flex items-start justify-between mb-5">
          <div>
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>{t('onboarding.title')}</h2>
            <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>{t('onboarding.subtitle')}</p>
          </div>
          <button onClick={() => finish()} disabled={importing} aria-label={t('onboarding.skip')} title={t('onboarding.skip')}
            className="p-1 rounded hover:bg-[var(--bg-secondary)] transition-colors disabled:opacity-50">
            <X size={14} className="text-gray-400" />
          </button>
        </div>

        {step === 'choice' && (
          <div>
            <div className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>{t('onboarding.choice.title')}</div>
            <div className="grid grid-cols-2 gap-2">
              {CHOICES.map((c) => (
                <button key={c.key} onClick={() => handleChoice(c.key)} disabled={importing}
                  className="text-left px-3 py-3 rounded-lg border transition-colors motion-reduce:transition-none hover:bg-[var(--bg-secondary)] active:bg-[var(--bg-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{ borderColor: 'var(--border)', outlineColor: 'var(--accent)' }}>
                  <div className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t(`onboarding.choice.${c.key}`)}</div>
                  <div className="text-[11px] mt-1 leading-snug" style={{ color: 'var(--text-muted)' }}>{t(`onboarding.choice.${c.key}.desc`)}</div>
                </button>
              ))}
            </div>
            <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
              <button onClick={runImport} disabled={importing}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border transition-colors disabled:opacity-50 hover:bg-[var(--bg-secondary)] active:bg-[var(--bg-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 disabled:focus-visible:outline-none"
                style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)', outlineColor: 'var(--accent)' }}>
                <Download size={12} />
                {importing ? t('onboarding.importing') : t('onboarding.import')}
              </button>
              {importDiagnostics(importResult)}
              {error && <p className="text-xs mt-2" style={{ color: 'var(--error)' }}>{error}</p>}
            </div>
            <div className="mt-5 flex justify-end">
              <button onClick={() => finish()} disabled={importing}
                className="px-3 py-1.5 text-xs rounded-lg border transition-colors motion-reduce:transition-none disabled:opacity-50"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>{t('onboarding.skip')}</button>
            </div>
          </div>
        )}

        {step === 'template' && (
          <div>
            {/* Desktop polish #9: import existing configuration — if the user
                already saved API keys (auth.json via /apikey or the app), offer
                to skip straight past onboarding. */}
            <div className="flex items-center gap-2 p-2.5 rounded-lg mb-3" style={{ backgroundColor: 'rgba(34,197,94,0.06)', border: '1px solid var(--border)' }}>
              <Check size={13} className="text-green-500 shrink-0" />
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                {t('onboarding.template_cli_hint', 'Already configured? Run `aether tui` and `/apikey <provider> <key>`, or add a provider in Settings - Providers & Routing.')}
              </p>
            </div>
            <div className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>{t('onboarding.template')}</div>
            <div className="grid grid-cols-2 gap-2">
              {PROVIDER_PRESETS.map((p) => (
                <button key={p.name} onClick={() => pickPreset(p)}
                  className="text-left px-3 py-2.5 rounded-lg border transition-colors hover:bg-[var(--bg-secondary)]"
                  style={{ borderColor: 'var(--border)' }}>
                  <div className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{p.name}</div>
                  <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>{p.api_url}</div>
                </button>
              ))}
            </div>
            <div className="mt-5 flex justify-end">
              <button onClick={() => finish()}
                className="px-3 py-1.5 text-xs rounded-lg border transition-colors"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>{t('onboarding.skip')}</button>
            </div>
            {importDiagnostics(importResult)}
          </div>
        )}

        {step === 'provider' && preset && (
          <div className="space-y-3">
            <label className="block">
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{t('onboarding.name')}</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg outline-none bg-[var(--content-bg)]"
                style={{ border: '1px solid var(--border)' }} />
            </label>
            <label className="block">
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{t('onboarding.url')}</span>
              <input value={form.api_url} onChange={(e) => setForm({ ...form, api_url: e.target.value })}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg outline-none font-mono bg-[var(--content-bg)]"
                style={{ border: '1px solid var(--border)' }} />
            </label>
            {!preset.local && (
              <label className="block">
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>{t('onboarding.key')}</span>
                <input value={form.api_key} onChange={(e) => setForm({ ...form, api_key: e.target.value })} type="password"
                  className="mt-1 w-full px-3 py-2 text-sm rounded-lg outline-none font-mono bg-[var(--content-bg)]"
                  style={{ border: '1px solid var(--border)' }} />
              </label>
            )}
            {error && <p className="text-xs" style={{ color: 'var(--error)' }}>{error}</p>}
            <div className="flex justify-between pt-1">
              <button onClick={() => { setStep('template'); setError('') }}
                className="px-3 py-1.5 text-xs rounded-lg border transition-colors"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>{t('chat.cancel')}</button>
              <button onClick={saveProvider} disabled={busy || !isComplete(preset, form)}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs rounded-lg text-white disabled:opacity-40 transition-opacity"
                style={{ backgroundColor: 'var(--accent)' }}>
                {busy ? <span>{t('onboarding.fetch')}</span> : <><span>{t('onboarding.next')}</span><ArrowRight size={12} /></>}
              </button>
            </div>
          </div>
        )}

        {step === 'first-session' && (
          <div>
            <div className="flex items-center gap-2 mb-3">
              <Check size={14} style={{ color: 'var(--accent)' }} />
              <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t('onboarding.first_session')}</span>
            </div>
            <p className="text-[11px] mb-4 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {t('onboarding.first_session_desc')}
            </p>
            <div className="mt-5 flex items-center justify-between">
              <button onClick={() => finish()}
                className="px-3 py-1.5 text-xs rounded-lg border transition-colors"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>{t('onboarding.skip')}</button>
              <div className="flex items-center gap-2">
                <button onClick={() => setStep('permission')}
                  className="px-3 py-1.5 text-xs rounded-lg border transition-colors"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>{t('onboarding.continue')}</button>
                <button onClick={async () => {
                  try {
                    const sid = await useStore.getState().newChat()
                    if (sid != null) setCreatedSession(true)
                  } catch {}
                }} disabled={createdSession}
                  className="flex items-center gap-1.5 px-4 py-1.5 text-xs rounded-lg text-white disabled:opacity-60 transition-opacity"
                  style={{ backgroundColor: 'var(--accent)' }}>
                  {createdSession ? <><span>{t('onboarding.created')}</span></> : <><span>{t('onboarding.first_session')}</span><ArrowRight size={12} /></>}
                </button>
              </div>
            </div>
          </div>
        )}

        {step === 'permission' && (
          <div>
            <div className="flex items-center gap-2 mb-3">
              <Shield size={14} style={{ color: 'var(--accent)' }} />
              <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t('onboarding.permission')}</span>
            </div>
            {importResult && importResult.created.providers > 0 && (
              <p className="text-[11px] mb-3" style={{ color: 'var(--text-muted)' }}>
                {t('onboarding.import.imported', String(importResult.created.providers), String(importResult.created.models))}
              </p>
            )}
            {importDiagnostics(importResult)}
            <div className="space-y-2">
              {MODES.map((m) => {
                const isSelected = selectedMode === m.key
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setSelectedMode(m.key)}
                    aria-pressed={isSelected}
                    className="w-full text-left px-3 py-2.5 rounded-lg border transition-colors motion-reduce:transition-none hover:border-[var(--accent)] hover:bg-[var(--bg-secondary)] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] cursor-pointer"
                    style={{
                      borderColor: isSelected ? 'var(--accent)' : 'var(--border)',
                      backgroundColor: isSelected ? 'var(--bg-secondary)' : 'transparent',
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {t(m.titleKey as any, m.fallbackTitle)}
                      </span>
                      {m.recommended && (
                        <span className="flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: 'var(--accent)', color: '#fff' }}>
                          <Check size={9} />{t('onboarding.ask_recommended', '推荐默认')}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {t(m.descKey as any, m.fallbackDesc)}
                    </div>
                  </button>
                )
              })}
            </div>
            <div className="mt-5 flex justify-end">
              <button onClick={() => finish(true)}
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs rounded-lg text-white transition-opacity motion-reduce:transition-none cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}>{t('onboarding.complete')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
