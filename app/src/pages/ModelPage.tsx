import { useState, useEffect } from 'react'
import { useStore } from '@/store'
import { Plus, Trash2, RefreshCw, Check, X, Globe, Key, Wifi, Edit2, Save, Bot, Zap } from 'lucide-react'
import Tooltip from '@/components/Tooltip'
import { t } from '@/utils/i18n'
import { PROVIDER_PRESETS } from '@/components/onboarding/providerPresets'
import ProviderQuotaRow from '@/components/settings/ProviderQuotaRow'

function PresetButtons({ onPick }: { onPick: (p: { name: string; api_url: string; api_format: string; local?: boolean }) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {PROVIDER_PRESETS.map((p) => (
        <button key={p.name} onClick={() => onPick(p)}
          title={p.local ? t('models.presets.local_hint') : t('models.presets.hint')}
          className="px-2 py-1 text-xs rounded-md border hover:bg-[var(--content-bg)] transition-colors"
          style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
          {p.name}
        </button>
      ))}
    </div>
  )
}

export default function ModelPage({ embedded = false }: { embedded?: boolean } = {}) {
  const providers = useStore((s) => s.providers)
  const modelsByProvider = useStore((s) => s.modelsByProvider)
  const loadProviders = useStore((s) => s.loadProviders)
  const addProvider = useStore((s) => s.addProvider)
  const updateProvider = useStore((s) => s.updateProvider)
  const deleteProvider = useStore((s) => s.deleteProvider)
  const loadModels = useStore((s) => s.loadModels)
  const addModel = useStore((s) => s.addModel)
  const deleteModel = useStore((s) => s.deleteModel)
  const loadAllModels = useStore((s) => s.loadAllModels)

  const [testingId, setTestingId] = useState<number | null>(null)
  const [testingLatencyId, setTestingLatencyId] = useState<number | null>(null)
  const [testResults, setTestResults] = useState<Record<number, { success: boolean; errorMessage?: string }>>({})
  const [latencyResults, setLatencyResults] = useState<Record<number, { success: boolean; latencyMs: number; errorMessage?: string; modelName?: string }>>({})
  const [quotaTicks, setQuotaTicks] = useState<Record<number, number>>({})
  const bumpQuotaTick = (providerId: number) =>
    setQuotaTicks((prev) => ({ ...prev, [providerId]: (prev[providerId] ?? 0) + 1 }))
  const [showAdd, setShowAdd] = useState(false)
  const [newProvider, setNewProvider] = useState({ name: '', api_url: '', api_key: '', api_format: 'openai' })
  const [showAddModel, setShowAddModel] = useState<number | null>(null)
  const [newModelName, setNewModelName] = useState('')
  const [editingProviderId, setEditingProviderId] = useState<number | null>(null)
  const [editData, setEditData] = useState({ name: '', api_url: '', api_key: '', api_format: 'openai' })
  // 一键检测本地 Ollama(学生免费方案): 探测 → 建 provider → 拉模型 → 选中推荐
  const [ollamaBusy, setOllamaBusy] = useState(false)
  const [ollamaState, setOllamaState] = useState<{ ok: boolean; text: string } | null>(null)
  // Per-provider fetch-models sync result (shown under the fetch button).
  const [fetchMsg, setFetchMsg] = useState<Record<number, string>>({})

  const detectOllama = async () => {
    setOllamaBusy(true)
    setOllamaState(null)
    try {
      const r = await window.electronAPI.provider.detectOllama()
      if (r.ok) {
        await loadProviders()
        await loadAllModels()
        if (r.providerId != null) await loadModels(r.providerId)
        setOllamaState({
          ok: true,
          text: r.recommended
            ? t('models.ollama_connected_rec', r.models?.length ?? 0, r.recommended)
            : t('models.ollama_connected'),
        })
      } else {
        setOllamaState({ ok: false, text: r.error || t('models.ollama_not_found') })
      }
    } catch {
      setOllamaState({ ok: false, text: t('models.ollama_detect_failed') })
    } finally {
      setOllamaBusy(false)
    }
  }

  useEffect(() => { loadProviders() }, [loadProviders])

  const handleTest = async (providerId: number) => {
    setTestingId(providerId)
    const start = Date.now()
    const result = await window.electronAPI.provider.testConnection(providerId)
    const latencyMs = typeof result?.latencyMs === 'number' ? result.latencyMs : (Date.now() - start)
    setTestResults((prev) => ({ ...prev, [providerId]: result }))
    if (result?.success) {
      setLatencyResults((prev) => ({
        ...prev,
        [providerId]: {
          success: true,
          latencyMs,
        },
      }))
    } else {
      setLatencyResults((prev) => {
        const next = { ...prev }
        delete next[providerId]
        return next
      })
    }
    bumpQuotaTick(providerId)
    setTestingId(null)
  }

  const handleTestModelLatency = async (providerId: number, modelName: string) => {
    setTestingLatencyId(providerId)
    try {
      const res = await window.electronAPI.provider.testLatency(providerId, modelName)
      setLatencyResults((prev) => ({ ...prev, [providerId]: { ...res, modelName } }))
    } catch (e: any) {
      setLatencyResults((prev) => ({ ...prev, [providerId]: { success: false, latencyMs: -1, errorMessage: e?.message || t('models.test_failed'), modelName } }))
    }
    bumpQuotaTick(providerId)
    setTestingLatencyId(null)
  }

  const handleFetchModels = async (providerId: number) => {
    setTestingId(providerId)
    try {
      const { names, added, removed } = await window.electronAPI.provider.fetchModels(providerId)
      await loadModels(providerId)
      await loadAllModels()
      let msg
      if (added.length || removed.length) {
        const parts = []
        if (added.length) parts.push(`+${added.length} 新增`)
        if (removed.length) parts.push(`-${removed.length} 移除`)
        msg = `同步完成: ${names.length} 个模型 (${parts.join(', ')})`
      } else {
        msg = `已是最新 (${names.length} 个模型)`
      }
      setFetchMsg((prev) => ({ ...prev, [providerId]: msg }))
    } catch {
      setFetchMsg((prev) => ({ ...prev, [providerId]: t('models.fetch_failed') }))
    }
    bumpQuotaTick(providerId)
    setTestingId(null)
  }

  const handleAddProvider = async () => {
    if (!newProvider.name || !newProvider.api_url) return
    await addProvider({ ...newProvider, api_format: newProvider.api_format || 'openai', enabled: 1 })
    setNewProvider({ name: '', api_url: '', api_key: '', api_format: 'openai' })
    setShowAdd(false)
  }

  return (
    <div className={embedded ? "w-full" : "flex-1 overflow-y-auto bg-transparent"}>
      <div className={embedded ? "w-full space-y-4" : "max-w-2xl mx-auto px-6 py-8"}>
        {!embedded && (
          <div className="flex items-center justify-between mb-8">
            <div>
              <h1 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>{t('models.title')}</h1>
              <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>{t('models.subtitle')}</p>
            </div>
            <button onClick={() => setShowAdd(!showAdd)}
              className="flex items-center gap-1.5 px-3 py-2 text-sm rounded-md border hover:bg-[var(--bg-secondary)] transition-colors"
              style={{ borderColor: 'var(--border)' }}>
              <Plus size={14} />{t('models.add_provider')}
            </button>
          </div>
        )}
        {embedded && (
          <div className="flex items-center justify-between pb-2">
            <span className="text-xs font-mono text-[var(--text-muted)]">
              已注册服务商 ({providers.length})
            </span>
            <button onClick={() => setShowAdd(!showAdd)}
              className="flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border hover:bg-[var(--bg-secondary)] transition-colors cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
              <Plus size={13} />{t('models.add_provider')}
            </button>
          </div>
        )}

        {showAdd && (
          <div className="mb-6 p-4 rounded-lg space-y-3" style={{ border: '1px solid var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
            <div>
              <div className="text-xs mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('models.presets')}</div>
              <div className="flex items-center gap-2 flex-wrap">
                <PresetButtons onPick={(p) => { setNewProvider({ name: p.name, api_url: p.api_url, api_key: '', api_format: p.api_format }); setShowAdd(true) }} />
                <button onClick={detectOllama} disabled={ollamaBusy}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md text-[var(--accent-fg)] disabled:opacity-50 transition-opacity"
                  style={{ backgroundColor: 'var(--accent)' }}>
                  <Bot size={13} /> {ollamaBusy ? t('models.detecting_ollama') : t('models.detect_ollama')}
                </button>
              </div>
              {ollamaState && (
                <div className="flex items-center gap-1.5 mt-1.5 text-[11px]" style={{ color: ollamaState.ok ? 'var(--success)' : 'var(--error)' }}>
                  {ollamaState.ok ? <Check size={12} className="shrink-0" /> : <X size={12} className="shrink-0" />}
                  <span>{ollamaState.text}</span>
                </div>
              )}
            </div>
            <input value={newProvider.name} onChange={(e) => setNewProvider({ ...newProvider, name: e.target.value })}
              placeholder={t('models.add_provider_name')}
              className="w-full px-3 py-2 text-sm rounded-md outline-none focus:border-gray-300 bg-[var(--content-bg)]"
              style={{ border: '1px solid var(--border)' }} />
            <input value={newProvider.api_url} onChange={(e) => setNewProvider({ ...newProvider, api_url: e.target.value })}
              placeholder={t('models.add_provider_url')}
              className="w-full px-3 py-2 text-sm rounded-md outline-none focus:border-gray-300 bg-[var(--content-bg)]"
              style={{ border: '1px solid var(--border)' }} />
            <input value={newProvider.api_key} onChange={(e) => setNewProvider({ ...newProvider, api_key: e.target.value })}
              placeholder={t('models.add_provider_key')} type="password"
              className="w-full px-3 py-2 text-sm rounded-md outline-none focus:border-gray-300 bg-[var(--content-bg)]"
              style={{ border: '1px solid var(--border)' }} />
            <div className="flex items-center gap-2">
              <label className="text-xs shrink-0" style={{ color: 'var(--text-muted)' }}>{t('models.api_format')}</label>
              <select value={newProvider.api_format} onChange={(e) => setNewProvider({ ...newProvider, api_format: e.target.value })}
                className="flex-1 px-2 py-1.5 text-xs rounded-md border outline-none bg-[var(--content-bg)]" style={{ borderColor: 'var(--border)' }}>
                <option value="openai">OpenAI (/chat/completions)</option>
                <option value="anthropic">Anthropic (/messages)</option>
                <option value="responses">OpenAI Responses (/responses)</option>
              </select>
            </div>
            <div className="flex gap-2">
              <button onClick={handleAddProvider} className="px-4 py-2 bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium rounded-md hover:opacity-90 transition-opacity">{t('models.save')}</button>
              <button onClick={() => setShowAdd(false)} className="px-4 py-2 text-xs rounded-md border hover:bg-[var(--bg-secondary)] transition-colors" style={{ borderColor: 'var(--border)' }}>{t('models.cancel')}</button>
            </div>
          </div>
        )}

        <div className="space-y-4">
          {providers.length === 0 && (
            <div className="text-center py-12 space-y-4">
              <div className="text-sm" style={{ color: 'var(--text-muted)' }}>{t('models.no_providers')}</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{t('models.presets.hint')}</div>
              <div className="flex justify-center"><PresetButtons onPick={(p) => { setNewProvider({ name: p.name, api_url: p.api_url, api_key: '', api_format: p.api_format }); setShowAdd(true) }} /></div>
            </div>
          )}
          {providers.map((provider) => {
            const models = modelsByProvider[provider.id] || []
            const testResult = testResults[provider.id]
            const isEditing = editingProviderId === provider.id

            return (
              <div key={provider.id} className="rounded-lg overflow-hidden" style={{ border: '1px solid var(--border)' }}>
                <div className="p-4" style={{ backgroundColor: 'var(--bg-secondary)', borderBottom: '1px solid var(--border)' }}>
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <Globe size={16} className="text-gray-400" />
                      {isEditing ? (
                        <input value={editData.name} onChange={(e) => setEditData({ ...editData, name: e.target.value })}
                          className="text-sm font-medium px-2 py-1 rounded border outline-none bg-[var(--content-bg)]" style={{ borderColor: 'var(--accent)' }} />
                      ) : (
                        <span className="font-medium text-sm" style={{ color: 'var(--text-primary)' }}>{provider.name}</span>
                      )}
                    </div>
                    <div className="flex gap-1">
                      {isEditing ? (
                        <button onClick={async () => {
                          await window.electronAPI.provider.update(provider.id, editData)
                          setEditingProviderId(null); loadProviders()
                        }} className="p-1 rounded hover:bg-[var(--border)] transition-colors">
                          <Save size={14} className="text-green-500" />
                        </button>
                      ) : (
                        <button onClick={() => { setEditingProviderId(provider.id); setEditData({ name: provider.name, api_url: provider.api_url, api_key: provider.api_key, api_format: provider.api_format || 'openai' }) }}
                          className="p-1 rounded hover:bg-[var(--border)] transition-colors">
                          <Edit2 size={14} className="text-gray-400" />
                        </button>
                      )}
                      <button onClick={() => deleteProvider(provider.id)} className="p-1 rounded hover:bg-[var(--border)] transition-colors">
                        <Trash2 size={14} className="text-gray-400" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 mb-3">
                    {isEditing ? (
                      <>
                        <input value={editData.api_url} onChange={(e) => setEditData({ ...editData, api_url: e.target.value })}
                          placeholder="API URL" className="w-full px-2 py-1.5 text-xs rounded border outline-none bg-[var(--content-bg)] mb-2 font-mono" style={{ borderColor: 'var(--accent)' }} />
                        <input value={editData.api_key} onChange={(e) => setEditData({ ...editData, api_key: e.target.value })}
                          placeholder="API Key" type="password" className="w-full px-2 py-1.5 text-xs rounded border outline-none bg-[var(--content-bg)] font-mono mb-2" style={{ borderColor: 'var(--accent)' }} />
                        <div className="flex items-center gap-2">
                          <label className="text-xs shrink-0" style={{ color: 'var(--text-muted)' }}>{t('models.api_format')}</label>
                          <select value={editData.api_format} onChange={(e) => setEditData({ ...editData, api_format: e.target.value })}
                            className="flex-1 px-2 py-1.5 text-xs rounded border outline-none bg-[var(--content-bg)]" style={{ borderColor: 'var(--accent)' }}>
                            <option value="openai">OpenAI (/chat/completions)</option>
                            <option value="anthropic">Anthropic (/messages)</option>
                            <option value="responses">OpenAI Responses (/responses)</option>
                          </select>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 text-sm">
                          <Globe size={12} className="text-gray-400 shrink-0" />
                          <span className="text-xs" style={{ color: 'var(--text-muted)', width: 60 }}>{t('models.api_url')}</span>
                          <span className="text-xs font-mono truncate" style={{ color: 'var(--text-secondary)' }}>{provider.api_url}</span>
                        </div>
                        <div className="flex items-center gap-2 text-sm">
                          <Key size={12} className="text-gray-400 shrink-0" />
                          <span className="text-xs" style={{ color: 'var(--text-muted)', width: 60 }}>{t('models.api_key')}</span>
                          <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                            {provider.api_key || t('models.add_provider_key')}
                          </span>
                        </div>
                        <ProviderQuotaRow
                          providerId={provider.id}
                          refreshKey={`${provider.api_url}|${provider.api_key}|${provider.api_format || ''}|${quotaTicks[provider.id] ?? 0}`}
                        />
                      </>
                    )}
                  </div>

                  <div className="flex gap-2 flex-wrap">
                    <Tooltip text={t('tooltip.model_test')}>
                      <button onClick={() => handleTest(provider.id)} disabled={testingId === provider.id}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border bg-[var(--content-bg)] hover:bg-[var(--bg-secondary)] disabled:opacity-50 press-scale transition-[background-color,border-color,opacity,transform] motion-reduce:transition-none"
                        style={{ borderColor: 'var(--border)' }}>
                        {testingId === provider.id ? <RefreshCw size={12} className="animate-spin" /> : <Wifi size={12} />}
                        {t('models.test')}
                      </button>
                    </Tooltip>
                    <Tooltip text={t('tooltip.model_fetch')}>
                      <button onClick={() => handleFetchModels(provider.id)} disabled={testingId === provider.id}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border bg-[var(--content-bg)] hover:bg-[var(--bg-secondary)] disabled:opacity-50 press-scale transition-[background-color,border-color,opacity,transform] motion-reduce:transition-none"
                        style={{ borderColor: 'var(--border)' }}>
                        <RefreshCw size={12} />{t('models.fetch')}
                      </button>
                    </Tooltip>
                  </div>

                  {(testResult !== undefined || latencyResults[provider.id] !== undefined) && (
                    <div className="mt-2 flex items-center gap-2 flex-wrap text-xs">
                      {testResult !== undefined && (
                        <span className={`inline-flex items-center gap-1 ${testResult.success ? 'text-green-600' : 'text-red-500'}`}>
                          {testResult.success ? <Check size={12} /> : <X size={12} />}
                          {testResult.success ? t('models.success') : (testResult.errorMessage || t('models.fail'))}
                        </span>
                      )}
                      {latencyResults[provider.id] !== undefined && (
                        latencyResults[provider.id].success && latencyResults[provider.id].latencyMs >= 0 ? (
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[11px] font-semibold border ${
                            latencyResults[provider.id].latencyMs < 400
                              ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30'
                              : latencyResults[provider.id].latencyMs < 1200
                                ? 'bg-amber-500/10 text-amber-600 border-amber-500/30'
                                : 'bg-rose-500/10 text-rose-600 border-rose-500/30'
                          }`}>
                            <Zap size={10} />
                            {latencyResults[provider.id].modelName ? `${latencyResults[provider.id].modelName}: ` : ''}
                            {latencyResults[provider.id].latencyMs} ms
                          </span>
                        ) : !latencyResults[provider.id].success && (
                          <span className="text-rose-500 text-[11px] inline-flex items-center gap-1">
                            <X size={12} />
                            {latencyResults[provider.id].modelName ? `[${latencyResults[provider.id].modelName}] ` : ''}
                            {latencyResults[provider.id].errorMessage || t('models.latency_timeout')}
                          </span>
                        )
                      )}
                    </div>
                  )}
                  {fetchMsg[provider.id] && (
                    <div className="mt-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {fetchMsg[provider.id]}
                    </div>
                  )}
                </div>

                <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {models.length === 0 && (
                    <div className="px-4 py-3 text-xs text-center" style={{ color: 'var(--text-muted)' }}>{t('models.no_models')}</div>
                  )}
                  {models.map((model) => (
                    <div key={model.id}
                      className="flex items-center justify-between px-4 py-2.5 text-sm cursor-pointer hover:bg-[var(--bg-secondary)] transition-colors"
                      onClick={() => {}}>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate" style={{ color: 'var(--text-primary)' }}>{model.model_name}</span>
                        {model.is_primary ? <span className="cost-badge" style={{ backgroundColor: 'var(--bg-secondary)', color: 'var(--text-muted)' }}>{t('models.default')}</span> : null}
                        {model.input_price_per_1k != null && (
                          <span className="cost-badge">${(model.input_price_per_1k || 0).toFixed(6)} / 1K</span>
                        )}
                        {model.fallback_order != null && (
                          <span className="text-[10px] text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded shrink-0">{t('models.fallback')} #{model.fallback_order}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Tooltip text={t('models.test_latency_hint')}>
                          <button onClick={(e) => { e.stopPropagation(); handleTestModelLatency(provider.id, model.model_name) }}
                            disabled={testingLatencyId === provider.id}
                            className="p-1 rounded hover:bg-[var(--border)] transition-colors disabled:opacity-50">
                            {testingLatencyId === provider.id ? <RefreshCw size={12} className="animate-spin text-amber-500" /> : <Zap size={12} className="text-amber-500" />}
                          </button>
                        </Tooltip>
                        <button onClick={(e) => { e.stopPropagation(); deleteModel(model.id); loadModels(provider.id); loadAllModels() }}
                          className="p-1 rounded hover:bg-[var(--border)] transition-colors opacity-0 hover:opacity-100">
                          <Trash2 size={12} className="text-gray-400" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="px-4 py-2" style={{ borderTop: '1px solid var(--border)', backgroundColor: 'var(--bg-secondary)' }}>
                  {showAddModel === provider.id ? (
                    <div className="flex gap-2">
                      <input value={newModelName} onChange={(e) => setNewModelName(e.target.value)}
                        placeholder={t('models.add_model_name')} autoFocus
                        className="flex-1 px-2 py-1 text-xs rounded border outline-none bg-[var(--content-bg)]" style={{ borderColor: 'var(--accent)' }}
                        onKeyDown={async (e) => {
                          if (e.key === 'Enter' && newModelName.trim()) {
                            await addModel({ provider_id: provider.id, model_name: newModelName.trim(), is_primary: 0, display_name: null, fallback_order: null, context_window: null, input_price_per_1k: null, output_price_per_1k: null })
                            setNewModelName(''); setShowAddModel(null)
                          }
                          if (e.key === 'Escape') setShowAddModel(null)
                        }} />
                      <button onClick={async () => {
                        if (newModelName.trim()) {
                          await addModel({ provider_id: provider.id, model_name: newModelName.trim(), is_primary: 0, display_name: null, fallback_order: null, context_window: null, input_price_per_1k: null, output_price_per_1k: null })
                          setNewModelName(''); setShowAddModel(null)
                        }
                      }} className="px-2 py-1 text-xs bg-[var(--accent)] text-[var(--accent-fg)] rounded-lg cursor-pointer">{t('models.add_model')}</button>
                    </div>
                  ) : (
                    <button onClick={() => setShowAddModel(provider.id)}
                      className="flex items-center gap-1 text-xs transition-colors" style={{ color: 'var(--text-muted)' }}>
                      <Plus size={12} />{t('models.add_model')}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
