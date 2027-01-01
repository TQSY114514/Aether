/**
 * Miniature geometric workbench mark for the empty chat state.
 * Pure CSS/SVG, zero deps, themed exclusively via CSS variables, and static
 * under prefers-reduced-motion.
 */
export default function WorkbenchMark() {
  return (
    <div
      className="wm-frame mx-auto mb-4 rounded-[6px] border overflow-hidden select-none"
      style={{
        width: 168,
        height: 98,
        borderColor: 'var(--border)',
        backgroundColor: 'var(--elevated-bg, var(--bg-primary))',
        boxShadow: 'var(--shadow-card)',
      }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 168 98"
        width="168"
        height="98"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="block w-full h-full"
      >
        {/* Left file tree sidebar */}
        <rect x="0" y="0" width="44" height="98" fill="var(--bg-secondary)" />
        <line x1="44" y1="0" x2="44" y2="98" stroke="var(--border)" strokeWidth="1" />

        {/* Active file row indicator (steps between tree items) */}
        <rect
          className="wm-tree-active"
          x="0"
          y="10"
          width="44"
          height="9"
          fill="var(--text-primary)"
          fillOpacity="0.1"
        />
        <rect
          className="wm-tree-active-bar"
          x="0"
          y="10"
          width="2"
          height="9"
          fill="var(--accent)"
        />

        {/* File tree entries (pixel-clean geometric stubs) */}
        <g fill="var(--text-muted)">
          <rect x="6" y="13" width="3" height="3" fillOpacity="0.55" />
          <rect x="12" y="13" width="20" height="3" fillOpacity="0.5" />

          <rect x="6" y="22" width="3" height="3" fillOpacity="0.4" />
          <rect x="12" y="22" width="15" height="3" fillOpacity="0.38" />

          <rect x="6" y="31" width="3" height="3" fillOpacity="0.4" />
          <rect x="12" y="31" width="22" height="3" fillOpacity="0.42" />

          {/* Nested entries */}
          <rect x="10" y="40" width="3" height="3" fillOpacity="0.32" />
          <rect x="16" y="40" width="16" height="3" fillOpacity="0.36" />

          <rect x="10" y="49" width="3" height="3" fillOpacity="0.45" />
          <rect x="16" y="49" width="20" height="3" fillOpacity="0.48" />

          <rect x="10" y="58" width="3" height="3" fillOpacity="0.32" />
          <rect x="16" y="58" width="14" height="3" fillOpacity="0.32" />

          <rect x="10" y="67" width="3" height="3" fillOpacity="0.32" />
          <rect x="16" y="67" width="19" height="3" fillOpacity="0.34" />

          <rect x="6" y="76" width="3" height="3" fillOpacity="0.4" />
          <rect x="12" y="76" width="18" height="3" fillOpacity="0.36" />

          <rect x="6" y="85" width="3" height="3" fillOpacity="0.35" />
          <rect x="12" y="85" width="13" height="3" fillOpacity="0.3" />
        </g>

        {/* Top tab bar */}
        <rect x="44" y="0" width="124" height="12" fill="var(--bg-secondary)" />
        <line x1="44" y1="12" x2="168" y2="12" stroke="var(--border)" strokeWidth="1" />
        {/* Active tab */}
        <rect x="44" y="0" width="36" height="12" fill="var(--elevated-bg, var(--bg-primary))" />
        <line x1="80" y1="0" x2="80" y2="12" stroke="var(--border)" strokeWidth="1" />
        <rect x="44" y="11" width="36" height="1" fill="var(--accent)" fillOpacity="0.85" />
        <rect x="50" y="4.5" width="19" height="3" fill="var(--text-primary)" fillOpacity="0.6" />
        <rect x="72" y="4.5" width="3" height="3" fill="var(--text-muted)" fillOpacity="0.4" />
        {/* Inactive tab */}
        <rect x="86" y="4.5" width="22" height="3" fill="var(--text-muted)" fillOpacity="0.4" />
        <rect x="111" y="4.5" width="3" height="3" fill="var(--text-muted)" fillOpacity="0.25" />

        {/* Line number gutter */}
        <rect x="44" y="12" width="10" height="86" fill="var(--bg-secondary)" fillOpacity="0.5" />
        <line x1="54" y1="12" x2="54" y2="98" stroke="var(--border)" strokeWidth="1" strokeOpacity="0.55" />
        <g fill="var(--text-muted)" fillOpacity="0.32">
          <rect x="47.5" y="18" width="3" height="3" />
          <rect x="47.5" y="25" width="3" height="3" />
          <rect x="47.5" y="34" width="3" height="3" />
          <rect x="47.5" y="41" width="3" height="3" />
          <rect x="47.5" y="48" width="3" height="3" />
          <rect x="47.5" y="55" width="3" height="3" />
          <rect x="47.5" y="64" width="3" height="3" />
          <rect x="47.5" y="71" width="3" height="3" />
          <rect x="47.5" y="78" width="3" height="3" />
          <rect x="47.5" y="87" width="3" height="3" />
        </g>

        {/* Code block scene A (two structured blocks + blinking accent cursor) */}
        <g className="wm-scene-a">
          {/* Header / imports */}
          <rect x="60" y="17.5" width="24" height="4" fill="var(--text-primary)" fillOpacity="0.55" />
          <rect x="87" y="17.5" width="3" height="4" fill="var(--text-muted)" fillOpacity="0.35" />
          <rect x="93" y="17.5" width="31" height="4" fill="var(--text-secondary)" fillOpacity="0.45" />

          <rect x="60" y="24.5" width="18" height="4" fill="var(--text-primary)" fillOpacity="0.45" />
          <rect x="81" y="24.5" width="26" height="4" fill="var(--text-muted)" fillOpacity="0.4" />

          {/* Function block 1 */}
          <g className="wm-line wm-line-1">
            <rect x="60" y="33.5" width="20" height="4" fill="var(--accent)" fillOpacity="0.45" />
            <rect x="83" y="33.5" width="25" height="4" fill="var(--text-primary)" fillOpacity="0.52" />
            <rect x="111" y="33.5" width="3" height="4" fill="var(--text-muted)" fillOpacity="0.38" />
          </g>
          <g className="wm-line wm-line-2">
            <rect x="67" y="40.5" width="19" height="4" fill="var(--text-secondary)" fillOpacity="0.52" />
            <rect x="89" y="40.5" width="3" height="4" fill="var(--text-muted)" fillOpacity="0.35" />
            <rect x="95" y="40.5" width="28" height="4" fill="var(--text-primary)" fillOpacity="0.4" />
          </g>
          <g className="wm-line wm-line-3">
            <rect x="67" y="47.5" width="27" height="4" fill="var(--text-primary)" fillOpacity="0.45" />
            <rect x="97" y="47.5" width="22" height="4" fill="var(--text-secondary)" fillOpacity="0.42" />
            <rect x="122" y="47.5" width="3" height="4" fill="var(--text-muted)" fillOpacity="0.35" />
          </g>
          <g className="wm-line wm-line-4">
            <rect x="67" y="54.5" width="36" height="4" fill="var(--text-secondary)" fillOpacity="0.48" />
            <rect x="106" y="54.5" width="13" height="4" fill="var(--text-muted)" fillOpacity="0.42" />
          </g>

          {/* Block 2 */}
          <g className="wm-line wm-line-5">
            <rect x="60" y="63.5" width="16" height="4" fill="var(--accent)" fillOpacity="0.42" />
            <rect x="79" y="63.5" width="3" height="4" fill="var(--text-muted)" fillOpacity="0.36" />
          </g>
          <g className="wm-line wm-line-6">
            <rect x="67" y="70.5" width="31" height="4" fill="var(--text-primary)" fillOpacity="0.44" />
            <rect x="101" y="70.5" width="22" height="4" fill="var(--text-secondary)" fillOpacity="0.42" />
          </g>
          <g className="wm-line wm-line-7">
            <rect x="67" y="77.5" width="15" height="4" fill="var(--text-secondary)" fillOpacity="0.46" />
            <rect x="85" y="77.5" width="26" height="4" fill="var(--text-primary)" fillOpacity="0.5" />
            <rect x="114" y="77.5" width="3" height="4" fill="var(--text-muted)" fillOpacity="0.35" />
            {/* Signature accent block caret */}
            <rect className="wm-caret" x="120" y="76.5" width="2.5" height="6" fill="var(--accent)" />
          </g>

          <rect x="60" y="86.5" width="24" height="4" fill="var(--text-muted)" fillOpacity="0.34" />
        </g>

        {/* Code block scene B (subtle highlight card + cursor, mirrors file switch) */}
        <g className="wm-scene-b">
          <rect
            x="58"
            y="16"
            width="102"
            height="46"
            fill="var(--bg-secondary)"
            fillOpacity="0.65"
            stroke="var(--border)"
            strokeWidth="0.75"
          />
          <rect x="63" y="21" width="16" height="4" fill="var(--text-primary)" fillOpacity="0.52" />
          <rect className="wm-caret-b" x="82" y="20" width="2.5" height="6" fill="var(--accent)" />
          <rect x="70" y="31" width="13" height="4" fill="var(--accent)" fillOpacity="0.4" />
          <rect x="86" y="31" width="22" height="4" fill="var(--text-secondary)" fillOpacity="0.45" />
          <rect x="111" y="31" width="16" height="4" fill="var(--text-muted)" fillOpacity="0.38" />
          <rect x="77" y="40" width="20" height="4" fill="var(--text-primary)" fillOpacity="0.48" />
          <rect x="100" y="40" width="30" height="4" fill="var(--text-secondary)" fillOpacity="0.42" />
          <rect x="133" y="40" width="19" height="4" fill="var(--text-primary)" fillOpacity="0.42" />
          <rect x="70" y="49" width="11" height="4" fill="var(--text-muted)" fillOpacity="0.38" />
          <rect x="60" y="68" width="22" height="4" fill="var(--text-primary)" fillOpacity="0.46" />
          <rect x="85" y="68" width="3" height="4" fill="var(--text-muted)" fillOpacity="0.35" />
          <rect x="91" y="68" width="29" height="4" fill="var(--text-secondary)" fillOpacity="0.38" />
        </g>
      </svg>
    </div>
  )
}
