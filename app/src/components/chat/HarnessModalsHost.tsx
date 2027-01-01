import { useEffect, useState } from 'react'
import { useStore } from '@/store'
import SessionInsightsModal from '@/components/chat/SessionInsightsModal'
import EvolutionLoopModal from '@/components/arena/EvolutionLoopModal'

export default function HarnessModalsHost() {
  const currentSessionId = useStore((s) => s.currentSessionId)
  const [insightsOpen, setInsightsOpen] = useState(false)
  const [evolveOpen, setEvolveOpen] = useState(false)
  const [evolveGoal, setEvolveGoal] = useState('')

  useEffect(() => {
    const onInsights = () => setInsightsOpen(true)
    const onEvolve = (ev: Event) => {
      const detail = (ev as CustomEvent<{ goal?: string }>)?.detail
      setEvolveGoal(typeof detail?.goal === 'string' ? detail.goal : '')
      setEvolveOpen(true)
    }
    window.addEventListener('aether:open-insights', onInsights)
    window.addEventListener('aether:open-evolve', onEvolve)
    return () => {
      window.removeEventListener('aether:open-insights', onInsights)
      window.removeEventListener('aether:open-evolve', onEvolve)
    }
  }, [])

  return (
    <>
      <SessionInsightsModal
        open={insightsOpen}
        sessionId={currentSessionId}
        onClose={() => setInsightsOpen(false)}
      />
      <EvolutionLoopModal
        open={evolveOpen}
        initialGoal={evolveGoal}
        onClose={() => setEvolveOpen(false)}
      />
    </>
  )
}
