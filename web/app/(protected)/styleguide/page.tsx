import { Grain } from "@/components/grain";
import { DraftWrapper } from "@/components/draft-wrapper";
import { LevelBadge } from "@/components/level-badge";
import { Mono } from "@/components/mono";

const RAMP = [
  ["--n900", "var(--n900)"],
  ["--n800", "var(--n800)"],
  ["--n700", "var(--n700)"],
  ["--n600", "var(--n600)"],
  ["--n500", "var(--n500)"],
  ["--n400", "var(--n400)"],
  ["--n300", "var(--n300)"],
  ["--n200", "var(--n200)"],
  ["--n100", "var(--n100)"],
];

const SPACING = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20];

type TypeRoleSpec = {
  cls: string;
  token: string;
  face: string;
  job: string;
  never: string;
  specimen: React.ReactNode;
};

// One entry per role. The specimens are real shapes from this corpus, so the
// page shows the job each face does rather than a pangram.
const TYPE_ROLES: TypeRoleSpec[] = [
  {
    cls: ".font-display",
    token: "--font-display",
    face: "Argent Pixel CF → Jacquard 12 → Pixelify Sans",
    job: "Chrome: headings, nav, section labels, buttons, tabs, facet labels, empty-state titles.",
    never:
      "Data or source text -- it uppercases, so process_step becomes PROCESS_STEP. Never below --fs-label (12px): an inline size beats the floor the class sets.",
    specimen: (
      <span className="font-display" style={{ fontSize: "var(--fs-h2)" }}>
        Scope applicability
      </span>
    ),
  },
  {
    cls: ".font-mono",
    token: "--font-mono",
    face: "IBM Plex Sans 500, tabular figures, slashed zero",
    job: "Every number, unit, code, id, page reference and cell value.",
    never:
      "Sentences -- an error message or a notice is body, with any number in it wrapped in <Mono>. Never uppercased: l/p/day and L/P/DAY are different claims.",
    specimen: (
      <span style={{ display: "inline-flex", gap: "var(--s-4)", flexWrap: "wrap", alignItems: "baseline" }}>
        <Mono style={{ fontSize: "var(--fs-mono-lg)" }}>≤ 95 l/p/day</Mono>
        <Mono>13.3.7</Mono>
        <Mono>kgCO2e/m²GIA</Mono>
        <Mono className="text-muted" style={{ fontSize: "var(--fs-sm)" }}>
          PDF p. 41 · p. 37
        </Mono>
      </span>
    ),
  },
  {
    cls: ".font-body",
    token: "--font-body",
    face: "IBM Plex Sans 400",
    job: "UI text and short prose: card titles, helper lines, empty states, excerpts of source text, figure descriptions.",
    never:
      "A value the reader might misread (use .font-mono), or the guidance itself on the item page (use prose).",
    specimen: (
      <span className="font-body" style={{ fontSize: "var(--fs-sm)" }}>
        Filters combine with AND, so a narrow topic and a specific document together can easily match nothing.
      </span>
    ),
  },
  {
    cls: ".font-prose",
    token: "--font-prose",
    face: "IBM Plex Sans 400, line-height --lh-prose, 66ch measure",
    job: "Long-form source text read line by line: the guidance paragraphs on the item page. Nothing else.",
    never:
      "Labels, data, UI, snippets or any excerpt -- and not figure descriptions, which a model wrote. Values inside it keep <Mono>.",
    specimen: (
      <p className="font-prose" style={{ fontSize: "var(--fs-body)", maxWidth: "66ch", margin: 0 }}>
        Water features should be designed to recirculate, with top-up drawn from harvested rainwater rather than the
        mains. Where a feature is unavoidable, specify fittings that hold total consumption to{" "}
        <Mono>≤ 95 l/p/day</Mono> across the dwelling.
      </p>
    ),
  },
];

// [token, value, where it is used, which face specimens it]
const TYPE_SCALE: [string, string, string, string][] = [
  ["--fs-h1", "32–52px", "item title, wordmark", "font-display"],
  ["--fs-h2", "22–32px", "page titles", "font-display"],
  ["--fs-mono-lg", "20px", "a value on its own line", "font-mono"],
  ["--fs-h3", "18px", "empty-state title, nav wordmark", "font-display"],
  ["--fs-body", "16px", "default; prose", "font-body"],
  ["--fs-sm", "14px", "excerpts, meta, page refs, links", "font-body"],
  ["--fs-label", "12px", "section labels, buttons; bitmap floor", "font-display"],
  ["--fs-micro", "10px", "DataLabel, flags; mono/body only, never bitmap", "font-mono"],
];

function TypeRole({ role: r }: { role: TypeRoleSpec }) {
  return (
    <div style={{ borderTop: "var(--border-width) solid var(--border)", paddingTop: "var(--s-3)" }}>
      <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap", alignItems: "baseline", marginBottom: "var(--s-2)" }}>
        <Mono style={{ fontSize: "var(--fs-sm)" }}>{r.cls}</Mono>
        <Mono className="text-muted" style={{ fontSize: "var(--fs-micro)" }}>
          {r.token}
        </Mono>
        <span className="font-body text-muted" style={{ fontSize: "var(--fs-micro)" }}>
          {r.face}
        </span>
      </div>
      <div style={{ marginBottom: "var(--s-3)" }}>{r.specimen}</div>
      <p className="font-body" style={{ fontSize: "var(--fs-sm)", margin: "0 0 var(--s-1)" }}>
        {r.job}
      </p>
      <p className="font-body text-muted" style={{ fontSize: "var(--fs-sm)", margin: 0 }}>
        Not for: {r.never}
      </p>
    </div>
  );
}

function Swatch({ name, value }: { name: string; value: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--s-1)" }}>
      <div
        style={{
          height: 48,
          background: value,
          border: "var(--border-width) solid var(--border)",
        }}
      />
      <Mono className="text-muted" style={{ fontSize: "var(--fs-micro)" }}>
        {name}
      </Mono>
    </div>
  );
}

// Local to this page rather than components/ui's Section, and deliberately so:
// this one is a specimen frame with a heavier rule, sitting inside a panel that
// forces its own theme. Sharing the app's Section would make the styleguide
// look like a page of the app instead of a description of it.
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: "var(--s-10)" }}>
      <h2
        className="font-display"
        style={{
          fontSize: "var(--fs-h3)",
          borderBottom: "var(--border-width-strong) solid var(--border-strong)",
          paddingBottom: "var(--s-2)",
          marginBottom: "var(--s-4)",
        }}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

/** One labelled line of specimens, so every control is comparable at rest. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", gap: "var(--s-3)", alignItems: "center", flexWrap: "wrap", marginBottom: "var(--s-4)" }}>
      <Mono className="text-muted" style={{ fontSize: "var(--fs-micro)", width: "9ch", flexShrink: 0 }}>
        {label}
      </Mono>
      {children}
    </div>
  );
}

function ThemePanel({ theme }: { theme: "light" | "dark" }) {
  return (
    <div
      data-theme={theme}
      style={{
        background: "var(--bg)",
        color: "var(--text)",
        padding: "var(--s-6)",
        border: "var(--border-width-strong) solid var(--border-strong)",
      }}
    >
      <p className="font-display text-muted" style={{ fontSize: "var(--fs-label)", marginBottom: "var(--s-4)" }}>
        theme: {theme}
      </p>

      <Section title="Neutral ramp + accent">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "var(--s-3)" }}>
          {RAMP.map(([name, value]) => (
            <Swatch key={name} name={name} value={value} />
          ))}
          <Swatch name="--mint" value="var(--mint)" />
          <Swatch name="--mint-deep" value="var(--mint-deep)" />
        </div>
      </Section>

      <Section title="Level bands (source colour-coding)">
        <div style={{ display: "flex", gap: "var(--s-3)", alignItems: "center", flexWrap: "wrap" }}>
          <LevelBadge ordinal={1} />
          <LevelBadge ordinal={2} />
          <LevelBadge ordinal={3} />
          <LevelBadge ordinal={4} />
          <Mono className="text-muted" style={{ fontSize: "var(--fs-sm)" }}>
            level-1 · level-2 · level-3 · level-4
          </Mono>
        </div>
      </Section>

      <Section title="Semantic surfaces">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "var(--s-3)" }}>
          {["bg", "surface", "surface-sunken", "border"].map((tok) => (
            <Swatch key={tok} name={`--${tok}`} value={`var(--${tok})`} />
          ))}
        </div>
      </Section>

      <Section title="Typography — two faces, four roles">
        <p className="font-body text-muted" style={{ fontSize: "var(--fs-sm)", margin: "0 0 var(--s-4)" }}>
          Two typefaces: Argent Pixel for chrome, IBM Plex Sans for everything a
          reader reads. Pick the role by what the text is, not by how it should
          look. Every role is a class in globals.css over a token in tokens.css;
          nothing sets a font-family of its own, and every size is an --fs-*
          token. Data, body and prose share Plex Sans on purpose -- tabular
          figures and weight carry the data role, so a value never blends into
          the sentence around it. --font-mono keeps its name because the role is
          data; it is no longer a monospace. Literal machine output (code, kbd,
          pre) uses the system monospace, which is never loaded.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--s-5)" }}>
          {TYPE_ROLES.map((r) => (
            <TypeRole key={r.cls} role={r} />
          ))}
        </div>

        <h3 className="font-display" style={{ fontSize: "var(--fs-label)", margin: "var(--s-6) 0 var(--s-2)" }}>
          Excerpts of source text
        </h3>
        <p className="font-body" style={{ fontSize: "var(--fs-sm)", margin: "0 0 var(--s-3)" }}>
          A cut-down piece of the source -- a browse snippet, the matched passage on
          an item, a statement in a matrix cell or review card, a page&apos;s raw
          text -- is <Mono>.font-body</Mono> at <Mono>--fs-sm</Mono>, never{" "}
          <Mono>.font-prose</Mono>. Excerpts are scanned beside metadata, not
          read line by line, so they keep the tighter body leading; and the
          snippet you click on browse must look like the passage it lands on.
          Figure descriptions are body for a second reason: a model wrote them, so
          they are not source text at all.
        </p>
        <div className="card" style={{ padding: "var(--s-3)" }}>
          <p className="font-body text-muted" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
            …non-potable demand met by{" "}
            <mark style={{ background: "var(--accent-surface)", color: "var(--text)" }}>rainwater harvesting</mark>{" "}
            where roof area allows…
          </p>
          <div style={{ marginTop: "var(--s-2)" }}>
            <Mono className="text-muted" style={{ fontSize: "var(--fs-sm)" }}>
              Multifamily typology catalogue · PDF p. 41 · p. 37
            </Mono>
          </div>
        </div>

        <h3 className="font-display" style={{ fontSize: "var(--fs-label)", margin: "var(--s-6) 0 var(--s-2)" }}>
          Conventions
        </h3>
        <ul className="font-body" style={{ fontSize: "var(--fs-sm)", margin: 0, paddingLeft: "var(--s-5)" }}>
          <li>
            Page references are spelled <Mono>p. 37</Mono> (printed) and <Mono>PDF p. 12</Mono>{" "}
            (index), mono, <Mono>--fs-sm</Mono>, everywhere -- CiteRef, page links,
            the copied citation.
          </li>
          <li>
            Section labels are <Mono>.font-display</Mono> at <Mono>--fs-label</Mono>; page
            titles at <Mono>--fs-h2</Mono>. Record and card titles are body, weight 600.
          </li>
          <li>
            A link standing on its own (back, next, open page) is mono; a link inside
            a sentence takes the sentence&apos;s face.
          </li>
          <li>
            Field labels for data (item type, Key facts) are DataLabel: mono,{" "}
            <Mono>--fs-micro</Mono>, tracked. Taxonomy terms in chips and selects are mono.
          </li>
        </ul>

        <h3 className="font-display" style={{ fontSize: "var(--fs-label)", margin: "var(--s-6) 0 var(--s-2)" }}>
          Size scale
        </h3>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--s-2)" }}>
          {TYPE_SCALE.map(([token, value, note, face]) => (
            <div
              key={token}
              style={{ display: "grid", gridTemplateColumns: "13ch minmax(0, 1fr)", gap: "var(--s-3)", alignItems: "baseline" }}
            >
              <Mono className="text-muted" style={{ fontSize: "var(--fs-micro)" }}>
                {token} · {value}
              </Mono>
              <span>
                <span className={face} style={{ fontSize: `var(${token})` }}>
                  {face === "font-mono" ? "≤ 95 l/p/day" : "Water features"}
                </span>{" "}
                <span className="font-body text-muted" style={{ fontSize: "var(--fs-micro)" }}>
                  {note}
                </span>
              </span>
            </div>
          ))}
        </div>
        <p className="font-mono text-muted" style={{ fontSize: "var(--fs-micro)", margin: "var(--s-3) 0 0" }}>
          --lh-tight 1.1 display · --lh-body 1.5 body/mono · --lh-prose 1.6 prose
        </p>
      </Section>

      <Section title="Spacing — 4px grid">
        <div style={{ display: "flex", alignItems: "flex-end", gap: "var(--s-2)" }}>
          {SPACING.map((n) => (
            <div key={n} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "var(--s-1)" }}>
              <div style={{ width: 16, height: `var(--s-${n})`, background: "var(--accent)" }} />
              <Mono className="text-muted" style={{ fontSize: "var(--fs-micro)" }}>
                s-{n}
              </Mono>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Hard shadow">
        <div
          className="shadow-hard"
          style={{
            background: "var(--surface)",
            border: "var(--border-width) solid var(--border-strong)",
            padding: "var(--s-4)",
            display: "inline-block",
          }}
        >
          <Mono style={{ fontSize: "var(--fs-sm)" }}>shadow-hard</Mono>
        </div>
      </Section>

      {/* This section is the point of the styleguide now. Its predecessor was a
          single button labelled "hover me (≤120ms)" with no :hover rule behind
          it — the clearest possible evidence of the bug this page exists to
          catch, sitting on the page meant to catch it. Every state of every
          control is specimened here, so the next person can see what exists
          rather than grep for it. */}
      <Section title="Interaction — hover, focus, press">
        <p className="font-body text-muted" style={{ fontSize: "var(--fs-sm)", margin: "0 0 var(--s-4)" }}>
          Rule 2: state transitions only, ≤160ms. Movement is mechanical — an
          object travels into its own hard shadow when pressed, never scales or
          fades. One geometry per state: focus draws the ring, hover casts the
          shadow, press travels into it. Colour may change in any of the three.
          Tab through these as well as hovering them — a focused control shows
          the outline and nothing else, so the ring never competes with a
          second square edge.
        </p>

        <Row label="button">
          <button className="btn btn-primary font-display">primary</button>
          <button className="btn btn-secondary font-display">secondary</button>
          <button className="btn btn-quiet font-display">quiet</button>
          <button className="btn btn-primary font-display" disabled>
            disabled
          </button>
          <button className="btn btn-secondary btn-sm font-display">small</button>
        </Row>

        <Row label="chip">
          <a href="#" className="chip chip-filled font-mono">
            topic energy <span className="chip-x" aria-hidden="true">×</span>
          </a>
          <a href="#" className="chip font-mono">
            scale building
          </a>
          <span className="chip font-mono">not a link</span>
        </Row>

        <Row label="tab">
          <a href="#" className="tab font-display" aria-current="page">
            pending
          </a>
          <a href="#" className="tab font-display">
            approved
          </a>
          <a href="#" className="tab font-display">
            rejected
          </a>
        </Row>

        <Row label="field">
          <input className="field font-body" placeholder="search text" />
          <select className="field font-mono" defaultValue="">
            <option value="">all</option>
          </select>
        </Row>

        <Row label="link">
          <a href="#" className="link font-mono">
            a text link
          </a>
          <a href="#" className="link font-body">
            in prose
          </a>
        </Row>

        <Row label="card-link">
          <a href="#" className="card card-link" style={{ padding: "var(--s-3)", width: 220 }}>
            <Mono style={{ fontSize: "var(--fs-sm)" }}>a result row</Mono>
          </a>
        </Row>
      </Section>

      <Section title="Provenance — draft / placeholder stamp">
        <div style={{ display: "flex", gap: "var(--s-4)", flexWrap: "wrap" }}>
          <DraftWrapper status="wip">
            <p className="font-body">This block came from a WIP source page.</p>
          </DraftWrapper>
          <DraftWrapper status="lorem">
            <p className="font-body">Lorem ipsum dolor sit amet — flagged, never served as fact.</p>
          </DraftWrapper>
        </div>
      </Section>

      <Section title="Grain (chrome surfaces only, never over a page scan)">
        <div style={{ display: "flex", gap: "var(--s-4)" }}>
          <div style={{ position: "relative", width: 160, height: 80, background: "var(--n900)", overflow: "hidden" }}>
            <Grain on="dark" />
          </div>
          <div style={{ position: "relative", width: 160, height: 80, background: "var(--n100)", border: "var(--border-width) solid var(--border)", overflow: "hidden" }}>
            <Grain on="light" />
          </div>
        </div>
      </Section>
    </div>
  );
}

export default function StyleguidePage() {
  return (
    // A <div>, not a <main>: this page now sits inside (protected), whose
    // layout already provides the one <main id="main"> the skip link targets.
    <div style={{ background: "var(--n800)", minHeight: "100dvh", padding: "var(--s-6)" }}>
      <h1
        className="font-display"
        style={{ color: "var(--n100)", fontSize: "var(--fs-h1)", margin: "0 0 var(--s-6) 0" }}
      >
        Styleguide
      </h1>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: "var(--s-6)",
        }}
      >
        <ThemePanel theme="light" />
        <ThemePanel theme="dark" />
      </div>
    </div>
  );
}
