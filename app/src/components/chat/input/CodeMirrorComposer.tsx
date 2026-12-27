import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Compartment, EditorState, Prec, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType, keymap, placeholder as cmPlaceholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { smoothCaretExtension } from './smoothCaret'

export interface CodeMirrorComposerHandle {
  focus: () => void
  setSelection: (pos: number) => void
  getSelection: () => { start: number; end: number }
  getValue: () => string
}

interface CodeMirrorComposerProps {
  value: string
  sessionId?: number | null
  ghostSuffix: string
  placeholder: string
  disabled?: boolean
  onChange: (value: string, cursorPos: number) => void
  onCursorChange?: (start: number, end: number) => void
  onCompositionStateChange?: (composing: boolean) => void
  onKeyDown?: (e: KeyboardEvent) => boolean | void
  onPaste?: (e: ClipboardEvent) => void
}

class GhostSuffixWidget extends WidgetType {
  constructor(readonly text: string) {
    super()
  }

  eq(other: GhostSuffixWidget) {
    return other.text === this.text
  }

  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-ghost-suffix'
    span.setAttribute('aria-hidden', 'true')
    span.style.color = 'var(--text-muted)'
    span.style.opacity = '0.55'
    span.style.pointerEvents = 'none'
    span.style.userSelect = 'none'
    span.style.whiteSpace = 'pre-wrap'
    span.textContent = this.text
    return span
  }

  ignoreEvent() {
    return true
  }
}

const setGhostEffect = StateEffect.define<string>()

const ghostField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none
  },
  update(decorations, tr) {
    let nextText: string | null = null
    for (const eff of tr.effects) {
      if (eff.is(setGhostEffect)) nextText = eff.value
    }
    if (nextText !== null) {
      if (!nextText) return Decoration.none
      const sel = tr.state.selection.main
      if (!sel.empty || sel.head !== tr.state.doc.length) return Decoration.none
      return Decoration.set([
        Decoration.widget({ widget: new GhostSuffixWidget(nextText), side: 1 }).range(sel.head),
      ])
    }
    if (tr.docChanged || tr.selection) {
      const sel = tr.state.selection.main
      if (!sel.empty || sel.head !== tr.state.doc.length) return Decoration.none
      return decorations.map(tr.changes)
    }
    return decorations
  },
  provide: (f) => EditorView.decorations.from(f),
})

const composerTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--text-primary)',
    fontSize: '13.5px',
    lineHeight: '1.6',
    letterSpacing: '-0.005em',
    fontFamily: 'inherit',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    overflowY: 'auto',
    maxHeight: '200px',
    fontFamily: 'inherit',
    lineHeight: '1.6',
  },
  '.cm-content': {
    padding: '2px 0',
    minHeight: '22px',
    caretColor: 'var(--text-primary)',
    fontFamily: 'inherit',
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--text-primary)',
  },
  '.cm-placeholder': {
    color: 'var(--text-muted)',
    opacity: '0.7',
  },
})

const CodeMirrorComposer = forwardRef<CodeMirrorComposerHandle, CodeMirrorComposerProps>(
  function CodeMirrorComposer(
    {
      value,
      sessionId,
      ghostSuffix,
      placeholder,
      disabled = false,
      onChange,
      onCursorChange,
      onCompositionStateChange,
      onKeyDown,
      onPaste,
    },
    ref
  ) {
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | null>(null)
    const placeholderCompRef = useRef(new Compartment())
    const historyCompRef = useRef(new Compartment())
    const lastSessionIdRef = useRef<number | null | undefined>(sessionId)
    const editableCompRef = useRef(new Compartment())
    const syncExternalRef = useRef(false)
    const pendingSelectionRef = useRef<number | null>(null)

    const callbacksRef = useRef({
      onChange,
      onCursorChange,
      onCompositionStateChange,
      onKeyDown,
      onPaste,
    })
    callbacksRef.current = {
      onChange,
      onCursorChange,
      onCompositionStateChange,
      onKeyDown,
      onPaste,
    }

    useImperativeHandle(ref, () => ({
      focus: () => {
        viewRef.current?.focus()
      },
      setSelection: (pos: number) => {
        const view = viewRef.current
        if (!view) {
          pendingSelectionRef.current = pos
          return
        }
        const clamped = Math.max(0, Math.min(pos, view.state.doc.length))
        view.dispatch({ selection: { anchor: clamped, head: clamped } })
      },
      getSelection: () => {
        const view = viewRef.current
        if (!view) return { start: 0, end: 0 }
        const sel = view.state.selection.main
        return { start: Math.min(sel.anchor, sel.head), end: Math.max(sel.anchor, sel.head) }
      },
      getValue: () => viewRef.current?.state.doc.toString() ?? '',
    }))

    useEffect(() => {
      const host = hostRef.current
      if (!host) return

      const placeholderComp = placeholderCompRef.current
      const editableComp = editableCompRef.current

      const state = EditorState.create({
        doc: value,
        extensions: [
          composerTheme,
          EditorView.lineWrapping,
          historyCompRef.current.of(history()),
          smoothCaretExtension(),
          ghostField,
          placeholderComp.of(cmPlaceholder(ghostSuffix ? '' : placeholder)),
          editableComp.of(EditorView.editable.of(!disabled)),
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (e, view) => {
                if (view.composing || e.isComposing || e.keyCode === 229) return false
                const handled = callbacksRef.current.onKeyDown?.(e)
                return Boolean(handled)
              },
              paste: (e) => {
                callbacksRef.current.onPaste?.(e)
                return e.defaultPrevented
              },
              compositionstart: () => {
                callbacksRef.current.onCompositionStateChange?.(true)
                return false
              },
              compositionend: (_e, view) => {
                callbacksRef.current.onCompositionStateChange?.(false)
                const sel = view.state.selection.main
                callbacksRef.current.onCursorChange?.(
                  Math.min(sel.anchor, sel.head),
                  Math.max(sel.anchor, sel.head)
                )
                return false
              },
            })
          ),
          keymap.of([...historyKeymap, ...defaultKeymap]),
          EditorView.updateListener.of((update) => {
            if (syncExternalRef.current) return
            const sel = update.state.selection.main
            const start = Math.min(sel.anchor, sel.head)
            const end = Math.max(sel.anchor, sel.head)
            if (update.docChanged) {
              callbacksRef.current.onChange(update.state.doc.toString(), sel.head)
            } else if (update.selectionSet) {
              callbacksRef.current.onCursorChange?.(start, end)
            }
          }),
        ],
      })

      const view = new EditorView({ state, parent: host })
      viewRef.current = view

      return () => {
        view.destroy()
        viewRef.current = null
      }
      // Mount once; incremental updates flow through dispatches below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const curDoc = view.state.doc.toString()
      if (curDoc === value) {
        if (pendingSelectionRef.current != null) {
          const clamped = Math.max(0, Math.min(pendingSelectionRef.current, curDoc.length))
          pendingSelectionRef.current = null
          view.dispatch({ selection: { anchor: clamped, head: clamped } })
        }
        return
      }
      const nextPos = pendingSelectionRef.current != null
        ? Math.max(0, Math.min(pendingSelectionRef.current, value.length))
        : value.length
      pendingSelectionRef.current = null
      syncExternalRef.current = true
      try {
        view.dispatch({
          changes: { from: 0, to: curDoc.length, insert: value },
          selection: { anchor: nextPos, head: nextPos },
        })
      } finally {
        syncExternalRef.current = false
      }
      callbacksRef.current.onCursorChange?.(nextPos, nextPos)
    }, [value])

    // Undo must not cross chat boundaries: a session switch replaces the doc,
    // and reusing the old history would let Ctrl+Z restore another chat's draft.
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      if (lastSessionIdRef.current === sessionId) return
      lastSessionIdRef.current = sessionId
      view.dispatch({ effects: historyCompRef.current.reconfigure([]) })
      view.dispatch({ effects: historyCompRef.current.reconfigure(history()) })
    }, [sessionId])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const activeGhost = view.composing ? '' : ghostSuffix
      view.dispatch({
        effects: [
          setGhostEffect.of(activeGhost),
          placeholderCompRef.current.reconfigure(cmPlaceholder(activeGhost ? '' : placeholder)),
        ],
      })
    }, [ghostSuffix, placeholder])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      view.dispatch({
        effects: editableCompRef.current.reconfigure(EditorView.editable.of(!disabled)),
      })
    }, [disabled])

    return <div ref={hostRef} className="w-full" />
  }
)

export default CodeMirrorComposer
