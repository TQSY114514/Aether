import { describe, it, expect } from 'vitest'
import { buildWordCorpus, completeTrailingWord } from './wordCompletion'

describe('wordCompletion engine', () => {
  it('completes identifiers learned from session messages', () => {
    const corpus = buildWordCorpus(
      [
        { role: 'assistant', content: 'Updated SubagentSupervisor to track active child sessions.' },
        { role: 'user', content: 'Please review SubagentSupervisor again.' },
      ],
      []
    )
    const hit = completeTrailingWord('Check SubagentSup', corpus)
    expect(hit).toEqual({ suffix: 'ervisor', word: 'SubagentSupervisor' })
  })

  it('completes Chinese phrases learned from prompt history', () => {
    const corpus = buildWordCorpus(
      [],
      ['帮我排查一下这个问题', '帮我排查一下侧边栏掉帧']
    )
    const hit = completeTrailingWord('帮我排', corpus)
    expect(hit).not.toBeNull()
    expect(hit!.suffix.length).toBeGreaterThan(0)
    expect(hit!.word.startsWith('帮我排')).toBe(true)
  })

  it('suggests next-word bigram after a space when repeated in history', () => {
    const corpus = buildWordCorpus(
      [],
      ['run tests now', 'run tests after fixing the bug']
    )
    expect(completeTrailingWord('run ', corpus)).toEqual({ suffix: 'tests', word: 'tests' })
    expect(completeTrailingWord('unknownword ', corpus)).toBeNull()
  })

  it('skips slash commands, URLs, paths, and @ references', () => {
    const corpus = buildWordCorpus(
      [{ role: 'user', content: 'Check SubagentSupervisor and https://github.com/example/repo' }],
      ['SubagentSupervisor check']
    )
    expect(completeTrailingWord('/sub', corpus)).toBeNull()
    expect(completeTrailingWord('see https://git', corpus)).toBeNull()
    expect(completeTrailingWord('edit @Sub', corpus)).toBeNull()
    expect(completeTrailingWord('open src/Sub', corpus)).toBeNull()
  })

  it('does not trigger bigram suggestions after paths, URLs, or @refs with trailing space', () => {
    const corpus = buildWordCorpus([], ['run tests now', 'run tests later'])
    expect(completeTrailingWord('open src/run ', corpus)).toBeNull()
    expect(completeTrailingWord('open https://example.com/run ', corpus)).toBeNull()
    expect(completeTrailingWord('open @run ', corpus)).toBeNull()
  })

  it('does not join bigrams across punctuation/skipped words or double-count duplicated prompts', () => {
    const corpus = buildWordCorpus(
      [{ role: 'user', content: 'run tests once' }],
      ['run tests once', 'run it now', 'run it now', 'run. Tests', 'run. Tests']
    )
    expect(completeTrailingWord('run ', corpus)).toBeNull()
  })

  it('preserves long >49-char identifiers and respects mixed-case matching', () => {
    const longName = 'VeryLongIdentifierNameThatDefinitelyExceedsFortyNineCharactersTotal'
    const corpus = buildWordCorpus([], [longName, 'SubagentSupervisor'])
    expect(completeTrailingWord('VeryLongIdent', corpus)).toEqual({
      suffix: longName.slice('VeryLongIdent'.length),
      word: longName,
    })
    expect(completeTrailingWord('inspect subagentsup', corpus)).toBeNull()
  })

  it('learns embedded code identifiers wrapped in punctuation without crossing bigram boundaries', () => {
    const corpus = buildWordCorpus(
      [{ role: 'assistant', content: 'Call parseWidget() and read const [widgetName] = state.' }],
      []
    )
    expect(completeTrailingWord('use parseWid', corpus)).toEqual({
      suffix: 'get',
      word: 'parseWidget',
    })
    expect(completeTrailingWord('use widgetNa', corpus)).toEqual({
      suffix: 'me',
      word: 'widgetName',
    })

    const secCorpus = buildWordCorpus(
      [{
        role: 'assistant',
        content:
          'Run `API_TOKEN=backtickSecret`, $env:API_TOKEN=envSecret, db_pass=dbSecretVal, pwd:pwdSecretVal, postgres://admin:hunter2@db.internal/app, call $dollarSym(), caféWidget, πcalculateTotal(), 调用alphaFunc().',
      }],
      []
    )
    expect(completeTrailingWord('use backtickS', secCorpus)).toBeNull()
    expect(completeTrailingWord('use envS', secCorpus)).toBeNull()
    expect(completeTrailingWord('use dbSec', secCorpus)).toBeNull()
    expect(completeTrailingWord('use pwdSec', secCorpus)).toBeNull()
    expect(completeTrailingWord('use hunt', secCorpus)).toBeNull()
    expect(completeTrailingWord('use dollarS', secCorpus)).toBeNull()
    expect(completeTrailingWord('use Wid', secCorpus)).toBeNull()
    expect(completeTrailingWord('use calculateT', secCorpus)).toBeNull()
    expect(completeTrailingWord('use alphaF', secCorpus)).toEqual({ suffix: 'unc', word: 'alphaFunc' })
  })
})
