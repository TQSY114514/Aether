import { describe, expect, it } from 'vitest'
import { parseErrorMessage } from './MessageErrorCard'

describe('parseErrorMessage', () => {
  it('extracts JSON error.message and adds channel guidance for new_api_error get_channel_failed', () => {
    const raw =
      '[agent error: HTTP 500: {"error":{"message":"No available channel for model spark-x2.5 under group auto (retry) (request id: 20261226)","type":"new_api_error","param":"","code":"get_channel_failed"}}]'
    const parsed = parseErrorMessage(raw)
    expect(parsed.statusBadge).toBe('HTTP 500')
    expect(parsed.headline).toContain('No available channel for model spark-x2.5')
    expect(parsed.hint).toBeTruthy()
  })

  it('recovers message even when JSON body is truncated mid-field', () => {
    const raw =
      '[agent error: HTTP 500: {"error":{"message":"Upstream timed out waiting for worker","code":"get_channel_fai]'
    const parsed = parseErrorMessage(raw)
    expect(parsed.statusBadge).toBe('HTTP 500')
    expect(parsed.headline).toBe('Upstream timed out waiting for worker')
  })

  it('adds rate-limit hint for HTTP 429', () => {
    const parsed = parseErrorMessage('[agent error: HTTP 429: Too many requests]')
    expect(parsed.statusBadge).toBe('HTTP 429')
    expect(parsed.hint).toBeTruthy()
  })
})
