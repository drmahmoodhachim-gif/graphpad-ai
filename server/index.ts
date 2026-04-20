import cors from 'cors'
import express from 'express'
import OpenAI from 'openai'
import { z } from 'zod'

type Provider = 'openai' | 'github' | 'compatible'

const requestSchema = z.object({
  prompt: z.string().min(1),
  recommendation: z.object({
    chart: z.string(),
    test: z.string(),
    rationale: z.string(),
  }),
  statsTable: z.array(
    z.object({
      metric: z.string(),
      value: z.string(),
    }),
  ),
  assumptions: z.array(
    z.object({
      name: z.string(),
      result: z.string(),
      details: z.string(),
    }),
  ),
  postHoc: z.array(
    z.object({
      comparison: z.string(),
      estimate: z.string(),
      pValue: z.string(),
      adjusted: z.string(),
    }),
  ),
  provider: z.enum(['openai', 'github', 'compatible']).optional(),
  model: z.string().optional(),
})

const app = express()
app.use(cors())
app.use(express.json({ limit: '2mb' }))

const providerDefaults: Record<Provider, { baseURL: string; model: string }> = {
  openai: {
    baseURL: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    model: process.env.OPENAI_MODEL ?? 'gpt-4.1-mini',
  },
  github: {
    baseURL:
      process.env.GITHUB_MODELS_BASE_URL ??
      'https://models.inference.ai.azure.com',
    model: process.env.GITHUB_MODEL ?? 'gpt-4.1-mini',
  },
  compatible: {
    baseURL:
      process.env.LLM_BASE_URL ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    model: process.env.LLM_MODEL ?? process.env.OPENAI_MODEL ?? 'gpt-4.1-mini',
  },
}

const resolveToken = (provider: Provider) => {
  if (provider === 'github') {
    return process.env.GITHUB_TOKEN || process.env.GITHUB_MODELS_TOKEN || ''
  }
  if (provider === 'compatible') {
    return process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || ''
  }
  return process.env.OPENAI_API_KEY || ''
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

app.post('/api/interpret', async (req, res) => {
  const parsed = requestSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid request payload',
      details: parsed.error.flatten(),
    })
    return
  }

  const body = parsed.data
  const provider = (body.provider ?? (process.env.LLM_PROVIDER as Provider) ?? 'openai') as Provider
  const defaults = providerDefaults[provider]
  const apiKey = resolveToken(provider)

  if (!apiKey) {
    res.status(400).json({
      error:
        'Missing API key. Set OPENAI_API_KEY, GITHUB_TOKEN, or LLM_API_KEY depending on provider.',
    })
    return
  }

  const model = body.model ?? defaults.model
  const client = new OpenAI({
    apiKey,
    baseURL: defaults.baseURL,
  })

  const statsBlock = body.statsTable.map((s) => `${s.metric}: ${s.value}`).join('\n')
  const assumptionsBlock = body.assumptions
    .map((a) => `- ${a.name}: ${a.result}. ${a.details}`)
    .join('\n')
  const postHocBlock =
    body.postHoc.length > 0
      ? body.postHoc
          .map(
            (p) =>
              `- ${p.comparison}; delta=${p.estimate}; p=${p.pValue}; adjusted=${p.adjusted}`,
          )
          .join('\n')
      : 'No post-hoc comparisons.'

  const system = `You are a biostatistics copilot for publication-ready reporting.
Provide concise, scientifically rigorous interpretation.
Do not hallucinate unavailable data.
Always include: (1) main finding, (2) assumptions caveat, (3) reporting sentence for manuscript, (4) suggested next analysis.`

  const user = `Study context prompt:
${body.prompt}

Recommended visualization: ${body.recommendation.chart}
Recommended test: ${body.recommendation.test}
Rationale: ${body.recommendation.rationale}

Statistics:
${statsBlock}

Assumption checks:
${assumptionsBlock}

Post-hoc:
${postHocBlock}`

  try {
    const completion = await client.chat.completions.create({
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    })

    const text = completion.choices[0]?.message?.content?.trim() || 'No interpretation generated.'
    res.json({ interpretation: text, model, provider })
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown LLM provider error.'
    res.status(500).json({ error: message })
  }
})

const port = Number(process.env.PORT ?? 8787)
app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`API listening on http://localhost:${port}`)
})
