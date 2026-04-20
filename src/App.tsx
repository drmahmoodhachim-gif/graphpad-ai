import { useMemo, useState } from 'react'
import type { ChangeEvent } from 'react'
import PlotlyReact from 'react-plotly.js'
import Plotly from 'plotly.js-dist-min'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'
import { jStat } from 'jstat'
import { mean, sampleStandardDeviation, tTestTwoSample } from 'simple-statistics'
import './App.css'

type Row = Record<string, string | number>
type DataRole = 'grouped_numeric' | 'numeric_only' | 'categorical_only'
type TestType = 'independent_t' | 'paired_t' | 'anova' | 'chi_square' | 'descriptive'
type Provider = 'openai' | 'github' | 'compatible'
type ThemePreset = 'nature' | 'nejm' | 'cell'

type Recommendation = {
  role: DataRole
  chart: 'bar' | 'box' | 'scatter' | 'histogram'
  test: TestType
  rationale: string
}

type StatRow = { metric: string; value: string }
type AssumptionRow = { name: string; result: string; details: string }
type PostHocRow = { comparison: string; estimate: string; pValue: string; adjusted: string }
type GroupData = { name: string; values: number[]; n: number; mean: number; sd: number }

const PlotComponent: any = (PlotlyReact as any).default ?? PlotlyReact

const parseValue = (value: string): string | number => {
  const t = value.trim()
  if (!t) return ''
  const n = Number(t)
  return Number.isFinite(n) ? n : t
}

const rowsFromCSV = (csvText: string): Row[] => {
  const parsed = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: true,
  })
  return (parsed.data as Record<string, string>[]).map((row) => {
    const rec: Row = {}
    Object.entries(row).forEach(([k, v]) => {
      rec[k] = parseValue(v ?? '')
    })
    return rec
  })
}

const unique = <T,>(arr: T[]) => [...new Set(arr)]
const pFmt = (p: number) => (p < 0.0001 ? '< 0.0001' : p.toFixed(4))

const recommend = (role: DataRole, groups: number, paired: boolean): Recommendation => {
  if (role === 'categorical_only') {
    return {
      role,
      chart: 'bar',
      test: 'chi_square',
      rationale: 'Categorical counts are visualized as bars and tested via chi-square.',
    }
  }
  if (role === 'numeric_only') {
    return {
      role,
      chart: 'histogram',
      test: 'descriptive',
      rationale: 'Single continuous outcomes are best summarized by distribution and descriptive stats.',
    }
  }
  if (groups === 2 && paired) {
    return {
      role,
      chart: 'box',
      test: 'paired_t',
      rationale: 'Two matched groups suggest paired t-test and paired distribution view.',
    }
  }
  if (groups === 2) {
    return {
      role,
      chart: 'bar',
      test: 'independent_t',
      rationale: 'Two independent groups suggest independent t-test.',
    }
  }
  return {
    role,
    chart: 'box',
    test: 'anova',
    rationale: 'Multiple groups suggest one-way ANOVA with post-hoc pairwise comparisons.',
  }
}

const themePresets: Record<
  ThemePreset,
  {
    name: string
    fontFamily: string
    titleSize: number
    axisSize: number
    palette: string[]
    gridColor: string
    background: string
  }
> = {
  nature: {
    name: 'Nature',
    fontFamily: 'Arial, Helvetica, sans-serif',
    titleSize: 18,
    axisSize: 13,
    palette: ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728'],
    gridColor: '#d9d9d9',
    background: '#ffffff',
  },
  nejm: {
    name: 'NEJM',
    fontFamily: '"Times New Roman", Times, serif',
    titleSize: 18,
    axisSize: 12,
    palette: ['#005f73', '#0a9396', '#94d2bd', '#ee9b00'],
    gridColor: '#e2e8f0',
    background: '#ffffff',
  },
  cell: {
    name: 'Cell',
    fontFamily: 'Helvetica, Arial, sans-serif',
    titleSize: 19,
    axisSize: 13,
    palette: ['#3b82f6', '#f97316', '#10b981', '#8b5cf6'],
    gridColor: '#d1d5db',
    background: '#ffffff',
  },
}

const skewness = (values: number[]) => {
  const m = mean(values)
  const s = sampleStandardDeviation(values)
  if (!Number.isFinite(s) || s === 0) return 0
  const n = values.length
  return (n / ((n - 1) * (n - 2))) * values.reduce((acc, x) => acc + ((x - m) / s) ** 3, 0)
}

const kurtosis = (values: number[]) => {
  const m = mean(values)
  const s = sampleStandardDeviation(values)
  if (!Number.isFinite(s) || s === 0) return 3
  const n = values.length
  const raw = values.reduce((acc, x) => acc + ((x - m) / s) ** 4, 0) / n
  return raw
}

const jarqueBera = (values: number[]) => {
  if (values.length < 8) return { jb: 0, p: 1, note: 'n<8, low power' }
  const s = skewness(values)
  const k = kurtosis(values)
  const n = values.length
  const jb = (n / 6) * (s ** 2 + ((k - 3) ** 2) / 4)
  const p = 1 - jStat.chisquare.cdf(jb, 2)
  return { jb, p, note: '' }
}

function App() {
  const [csvInput, setCsvInput] = useState(
    'Group,Value\nControl,8.1\nControl,7.8\nTreatedA,10.2\nTreatedA,9.7\nTreatedB,11.4\nTreatedB,10.9',
  )
  const [rows, setRows] = useState<Row[]>(rowsFromCSV(csvInput))
  const [groupColumn, setGroupColumn] = useState('Group')
  const [valueColumn, setValueColumn] = useState('Value')
  const [paired, setPaired] = useState(false)
  const [selectedRole, setSelectedRole] = useState<DataRole>('grouped_numeric')
  const [provider, setProvider] = useState<Provider>('openai')
  const [model, setModel] = useState('')
  const [theme, setTheme] = useState<ThemePreset>('nature')
  const [copilotPrompt, setCopilotPrompt] = useState(
    'Interpret these results for a Results section with clear caveats.',
  )
  const [interpretation, setInterpretation] = useState('')
  const [apiStatus, setApiStatus] = useState('')
  const [plotDiv, setPlotDiv] = useState<Plotly.PlotlyHTMLElement | null>(null)

  const columns = useMemo(() => (rows[0] ? Object.keys(rows[0]) : []), [rows])
  const numericColumns = useMemo(
    () => columns.filter((c) => rows.every((r) => r[c] === '' || typeof r[c] === 'number')),
    [columns, rows],
  )

  const grouped = useMemo(() => {
    const names = unique(
      rows.map((r) => String(r[groupColumn] ?? '').trim()).filter((x) => x.length > 0),
    )
    return names
      .map((name) => {
        const values = rows
          .filter((r) => String(r[groupColumn] ?? '').trim() === name)
          .map((r) => Number(r[valueColumn]))
          .filter((v) => Number.isFinite(v))
        if (values.length === 0) return null
        return {
          name,
          values,
          n: values.length,
          mean: mean(values),
          sd: values.length > 1 ? sampleStandardDeviation(values) : 0,
        } as GroupData
      })
      .filter((g): g is GroupData => g !== null)
  }, [rows, groupColumn, valueColumn])

  const recommendation = useMemo(
    () => recommend(selectedRole, grouped.length, paired),
    [selectedRole, grouped.length, paired],
  )

  const statsTable = useMemo(() => {
    const out: StatRow[] = []
    if (recommendation.test === 'descriptive') {
      const vals = rows
        .map((r) => Number(r[valueColumn]))
        .filter((v) => Number.isFinite(v))
      if (vals.length > 0) {
        out.push({ metric: 'N', value: String(vals.length) })
        out.push({ metric: 'Mean', value: mean(vals).toFixed(4) })
        out.push({
          metric: 'SD',
          value: vals.length > 1 ? sampleStandardDeviation(vals).toFixed(4) : 'NA',
        })
      }
      return out
    }

    if (recommendation.test === 'independent_t' && grouped.length === 2) {
      const t = Number(tTestTwoSample(grouped[0].values, grouped[1].values, 0))
      const df = grouped[0].n + grouped[1].n - 2
      const p = 2 * (1 - jStat.studentt.cdf(Math.abs(t), df))
      out.push({ metric: 'Test', value: 'Independent t-test' })
      out.push({ metric: 't', value: t.toFixed(4) })
      out.push({ metric: 'df', value: String(df) })
      out.push({ metric: 'p', value: pFmt(p) })
      return out
    }

    if (recommendation.test === 'paired_t' && grouped.length === 2) {
      const n = Math.min(grouped[0].n, grouped[1].n)
      if (n < 2) return [{ metric: 'Test', value: 'Need at least 2 paired values' }]
      const diffs = Array.from({ length: n }, (_, i) => grouped[0].values[i] - grouped[1].values[i])
      const t = mean(diffs) / (sampleStandardDeviation(diffs) / Math.sqrt(n))
      const df = n - 1
      const p = 2 * (1 - jStat.studentt.cdf(Math.abs(t), df))
      out.push({ metric: 'Test', value: 'Paired t-test' })
      out.push({ metric: 't', value: t.toFixed(4) })
      out.push({ metric: 'df', value: String(df) })
      out.push({ metric: 'p', value: pFmt(p) })
      return out
    }

    if (recommendation.test === 'anova' && grouped.length > 2) {
      const all = grouped.flatMap((g) => g.values)
      const gm = mean(all)
      const ssBetween = grouped.reduce((acc, g) => acc + g.n * (g.mean - gm) ** 2, 0)
      const ssWithin = grouped.reduce(
        (acc, g) => acc + g.values.reduce((s, x) => s + (x - g.mean) ** 2, 0),
        0,
      )
      const dfBetween = grouped.length - 1
      const dfWithin = all.length - grouped.length
      const f = (ssBetween / dfBetween) / (ssWithin / dfWithin)
      const p = 1 - jStat.centralF.cdf(f, dfBetween, dfWithin)
      out.push({ metric: 'Test', value: 'One-way ANOVA' })
      out.push({ metric: 'F', value: f.toFixed(4) })
      out.push({ metric: 'df', value: `${dfBetween}, ${dfWithin}` })
      out.push({ metric: 'p', value: pFmt(p) })
      return out
    }

    if (recommendation.test === 'chi_square') {
      const observed = grouped.map((g) => g.n)
      const total = observed.reduce((a, b) => a + b, 0)
      const expected = total / observed.length
      const chi = observed.reduce((acc, obs) => acc + ((obs - expected) ** 2) / expected, 0)
      const df = observed.length - 1
      const p = 1 - jStat.chisquare.cdf(chi, df)
      out.push({ metric: 'Test', value: 'Chi-square goodness-of-fit' })
      out.push({ metric: 'Chi-square', value: chi.toFixed(4) })
      out.push({ metric: 'df', value: String(df) })
      out.push({ metric: 'p', value: pFmt(p) })
      return out
    }

    return out
  }, [grouped, recommendation.test, rows, valueColumn])

  const assumptions = useMemo((): AssumptionRow[] => {
    if (grouped.length < 2 || !['anova', 'independent_t', 'paired_t'].includes(recommendation.test)) {
      return [{ name: 'Assumption checks', result: 'NA', details: 'Not required for current test.' }]
    }

    const normalityP = grouped.map((g) => ({ group: g.name, ...jarqueBera(g.values) }))
    const normalityPass = normalityP.every((g) => g.p > 0.05)
    const normalityDetails = normalityP
      .map((g) => `${g.group}: JB=${g.jb.toFixed(3)}, p=${pFmt(g.p)}`)
      .join(' | ')

    const deviations = grouped.map((g) => {
      const med = jStat.median(g.values) as number
      const absDev = g.values.map((v) => Math.abs(v - med))
      return { ...g, absDev, devMean: mean(absDev) }
    })
    const allDev = deviations.flatMap((d) => d.absDev)
    const grandDevMean = mean(allDev)
    const ssb = deviations.reduce((acc, d) => acc + d.absDev.length * (d.devMean - grandDevMean) ** 2, 0)
    const ssw = deviations.reduce(
      (acc, d) => acc + d.absDev.reduce((s, x) => s + (x - d.devMean) ** 2, 0),
      0,
    )
    const dfb = deviations.length - 1
    const dfw = allDev.length - deviations.length
    const leveneF = (ssb / dfb) / (ssw / dfw)
    const leveneP = 1 - jStat.centralF.cdf(leveneF, dfb, dfw)

    return [
      {
        name: 'Normality (Jarque-Bera per group)',
        result: normalityPass ? 'Pass (p>0.05)' : 'Potential violation',
        details: normalityDetails,
      },
      {
        name: 'Homoscedasticity (Levene median)',
        result: leveneP > 0.05 ? 'Pass (p>0.05)' : 'Potential violation',
        details: `F=${leveneF.toFixed(4)}, p=${pFmt(leveneP)}`,
      },
    ]
  }, [grouped, recommendation.test])

  const postHoc = useMemo((): PostHocRow[] => {
    if (recommendation.test !== 'anova' || grouped.length < 3) return []
    const all = grouped.flatMap((g) => g.values)
    const ssWithin = grouped.reduce(
      (acc, g) => acc + g.values.reduce((s, x) => s + (x - g.mean) ** 2, 0),
      0,
    )
    const dfWithin = all.length - grouped.length
    const mse = ssWithin / dfWithin
    const pairs: PostHocRow[] = []

    for (let i = 0; i < grouped.length; i += 1) {
      for (let j = i + 1; j < grouped.length; j += 1) {
        const gi = grouped[i]
        const gj = grouped[j]
        const diff = gi.mean - gj.mean
        const se = Math.sqrt((mse / 2) * (1 / gi.n + 1 / gj.n))
        const q = Math.abs(diff) / se
        const tApprox = q * Math.sqrt(2)
        const p = 2 * (1 - jStat.studentt.cdf(tApprox, dfWithin))
        pairs.push({
          comparison: `${gi.name} vs ${gj.name}`,
          estimate: diff.toFixed(4),
          pValue: pFmt(Math.min(1, p)),
          adjusted: 'Tukey-Kramer (t approximation)',
        })
      }
    }
    return pairs
  }, [grouped, recommendation.test])

  const plotData = useMemo(() => {
    const colors = themePresets[theme].palette
    if (recommendation.chart === 'histogram') {
      return [
        {
          type: 'histogram',
          x: rows.map((r) => Number(r[valueColumn])).filter((v) => Number.isFinite(v)),
          marker: { color: colors[0] },
          nbinsx: 20,
        },
      ]
    }
    if (recommendation.chart === 'box') {
      return grouped.map((g, idx) => ({
        type: 'box',
        name: g.name,
        y: g.values,
        marker: { color: colors[idx % colors.length] },
        boxpoints: 'all',
        jitter: 0.35,
      }))
    }
    return [
      {
        type: 'bar',
        x: grouped.map((g) => g.name),
        y: grouped.map((g) => g.mean),
        error_y: { type: 'data', array: grouped.map((g) => g.sd), visible: true },
        marker: { color: grouped.map((_, idx) => colors[idx % colors.length]) },
      },
    ]
  }, [grouped, recommendation.chart, rows, valueColumn, theme])

  const importFromText = () => setRows(rowsFromCSV(csvInput))

  const importFromFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    const ext = file.name.split('.').pop()?.toLowerCase()
    if (ext === 'csv' || ext === 'tsv') {
      file.text().then((text) => {
        const normalized = ext === 'tsv' ? text.replace(/\t/g, ',') : text
        setCsvInput(normalized)
        setRows(rowsFromCSV(normalized))
      })
      return
    }
    const reader = new FileReader()
    reader.onload = (e) => {
      const data = new Uint8Array(e.target?.result as ArrayBuffer)
      const wb = XLSX.read(data, { type: 'array' })
      const sheet = wb.Sheets[wb.SheetNames[0]]
      const jsonRows = XLSX.utils.sheet_to_json<Record<string, string | number>>(sheet)
      const normalized = jsonRows.map((row) => {
        const rec: Row = {}
        Object.entries(row).forEach(([k, v]) => {
          rec[k] = typeof v === 'number' ? v : parseValue(String(v))
        })
        return rec
      })
      setRows(normalized)
      setCsvInput(Papa.unparse(normalized.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)])))))
    }
    reader.readAsArrayBuffer(file)
  }

  const exportFigure = async (format: 'png' | 'svg' | 'pdf') => {
    if (!plotDiv) return
    if (format === 'pdf') {
      const { jsPDF } = await import('jspdf')
      const png = await Plotly.toImage(plotDiv, { format: 'png', width: 2200, height: 1400, scale: 2 })
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'px' })
      pdf.addImage(png, 'PNG', 20, 20, 800, 500)
      pdf.save(`figure_${theme}.pdf`)
      return
    }
    await Plotly.downloadImage(plotDiv, {
      format,
      filename: `figure_${theme}_${Date.now()}`,
      width: 2400,
      height: 1600,
    })
  }

  const runInterpretation = async () => {
    setApiStatus('Generating interpretation...')
    setInterpretation('')
    try {
      const response = await fetch('/api/interpret', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: copilotPrompt,
          provider,
          model: model.trim() || undefined,
          recommendation,
          statsTable,
          assumptions,
          postHoc,
        }),
      })
      const payload = (await response.json()) as { interpretation?: string; error?: string }
      if (!response.ok) {
        throw new Error(payload.error ?? 'Interpretation request failed')
      }
      setInterpretation(payload.interpretation ?? 'No interpretation returned.')
      setApiStatus('Interpretation ready.')
    } catch (error) {
      setApiStatus(error instanceof Error ? error.message : 'Unknown error')
    }
  }

  const t = themePresets[theme]

  return (
    <main className="layout">
      <header className="card">
        <h1>GraphPad-style AI Figure Studio</h1>
        <p>Full workflow: ingestion, assumptions, post-hoc tests, journal themes, and LLM interpretation.</p>
      </header>

      <section className="grid">
        <article className="card">
          <h2>1) Data Entry</h2>
          <textarea aria-label="Data input area" value={csvInput} onChange={(e) => setCsvInput(e.target.value)} rows={10} />
          <div className="row">
            <button onClick={importFromText}>Parse Text</button>
            <input aria-label="Upload data file" type="file" accept=".csv,.tsv,.xlsx,.xls" onChange={importFromFile} />
          </div>
        </article>

        <article className="card">
          <h2>2) Methods + Theme Preset</h2>
          <label>
            Data scenario
            <select value={selectedRole} onChange={(e) => setSelectedRole(e.target.value as DataRole)}>
              <option value="grouped_numeric">Grouped numeric outcome</option>
              <option value="numeric_only">Single numeric outcome</option>
              <option value="categorical_only">Categorical counts</option>
            </select>
          </label>
          <label>
            Group column
            <select value={groupColumn} onChange={(e) => setGroupColumn(e.target.value)}>
              {columns.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label>
            Value column
            <select value={valueColumn} onChange={(e) => setValueColumn(e.target.value)}>
              {numericColumns.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={paired} onChange={(e) => setPaired(e.target.checked)} />
            Paired samples
          </label>
          <label>
            Journal style preset
            <select value={theme} onChange={(e) => setTheme(e.target.value as ThemePreset)}>
              <option value="nature">Nature</option>
              <option value="nejm">NEJM</option>
              <option value="cell">Cell</option>
            </select>
          </label>
          <div className="result">
            <p><strong>Recommended chart:</strong> {recommendation.chart}</p>
            <p><strong>Recommended test:</strong> {recommendation.test}</p>
            <p><strong>Rationale:</strong> {recommendation.rationale}</p>
          </div>
        </article>
      </section>

      <section className="grid">
        <article className="card">
          <h2>3) Figure + Export</h2>
          <PlotComponent
            data={plotData}
            layout={{
              title: `${t.name} themed figure`,
              paper_bgcolor: t.background,
              plot_bgcolor: t.background,
              xaxis: { title: groupColumn, gridcolor: t.gridColor },
              yaxis: { title: valueColumn, gridcolor: t.gridColor },
              font: { family: t.fontFamily, size: t.axisSize, color: '#111827' },
              titlefont: { family: t.fontFamily, size: t.titleSize },
              margin: { l: 70, r: 20, t: 60, b: 60 },
            }}
            style={{ width: '100%', height: '460px' }}
            config={{ responsive: true, displaylogo: false }}
            onInitialized={(_figure: unknown, graphDiv: unknown) => setPlotDiv(graphDiv as Plotly.PlotlyHTMLElement)}
            onUpdate={(_figure: unknown, graphDiv: unknown) => setPlotDiv(graphDiv as Plotly.PlotlyHTMLElement)}
          />
          <div className="row">
            <button onClick={() => exportFigure('png')}>High-res PNG</button>
            <button onClick={() => exportFigure('svg')}>SVG</button>
            <button onClick={() => exportFigure('pdf')}>PDF</button>
          </div>
        </article>

        <article className="card">
          <h2>4) Stats + Assumptions + Post-hoc</h2>
          <table>
            <thead><tr><th>Metric</th><th>Value</th></tr></thead>
            <tbody>{statsTable.map((r) => <tr key={r.metric}><td>{r.metric}</td><td>{r.value}</td></tr>)}</tbody>
          </table>
          <h3>Assumptions</h3>
          <table>
            <thead><tr><th>Check</th><th>Result</th><th>Details</th></tr></thead>
            <tbody>{assumptions.map((a) => <tr key={a.name}><td>{a.name}</td><td>{a.result}</td><td>{a.details}</td></tr>)}</tbody>
          </table>
          <h3>Post-hoc comparisons</h3>
          <table>
            <thead><tr><th>Comparison</th><th>Delta mean</th><th>p-value</th><th>Method</th></tr></thead>
            <tbody>
              {postHoc.length === 0 ? (
                <tr><td colSpan={4}>No post-hoc analysis for current setup.</td></tr>
              ) : (
                postHoc.map((p) => (
                  <tr key={p.comparison}>
                    <td>{p.comparison}</td><td>{p.estimate}</td><td>{p.pValue}</td><td>{p.adjusted}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </article>
      </section>

      <section className="card">
        <h2>5) LLM Orchestration (OpenAI / GitHub Models)</h2>
        <div className="row">
          <label>
            Provider
            <select value={provider} onChange={(e) => setProvider(e.target.value as Provider)}>
              <option value="openai">OpenAI</option>
              <option value="github">GitHub Models</option>
              <option value="compatible">OpenAI-compatible</option>
            </select>
          </label>
          <label>
            Model (optional override)
            <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="e.g., gpt-4.1-mini" />
          </label>
        </div>
        <label>
          Interpretation prompt
          <textarea value={copilotPrompt} onChange={(e) => setCopilotPrompt(e.target.value)} rows={4} />
        </label>
        <div className="row">
          <button onClick={runInterpretation}>Generate AI Interpretation</button>
          <input readOnly value={apiStatus} aria-label="API status" />
        </div>
        <div className="result">
          <p><strong>Output:</strong></p>
          <p className="prewrap">{interpretation || 'No interpretation yet.'}</p>
        </div>
      </section>
    </main>
  )
}

export default App
