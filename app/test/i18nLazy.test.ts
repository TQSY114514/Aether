import { describe, expect, it } from 'vitest'
import { getLang, setLangAsync, t } from '../src/utils/i18n'

describe('i18n lazy locale loading', () => {
  it('has English available synchronously and loads zh-CN lazily on demand', async () => {
    await setLangAsync('en')
    expect(getLang()).toBe('en')
    const enVal = t('common.save')
    expect(enVal).not.toBe('common.save')

    await setLangAsync('zh-CN')
    expect(getLang()).toBe('zh-CN')
    const zhVal = t('common.save')
    expect(zhVal).not.toBe('common.save')
    expect(zhVal).not.toBe(enVal)
  })

  it('keeps the latest requested locale when concurrent setLangAsync calls resolve', async () => {
    const p1 = setLangAsync('ja')
    const p2 = setLangAsync('de')
    await Promise.all([p1, p2])
    expect(getLang()).toBe('de')
    await setLangAsync('en')
    expect(getLang()).toBe('en')
  })

  it('falls back to English key text when a translation key does not exist', async () => {
    await setLangAsync('en')
    expect(t('nonexistent.lazy.key')).toBe('nonexistent.lazy.key')
  })
})
