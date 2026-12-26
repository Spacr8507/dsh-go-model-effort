// dsh-go-model-effort 2.0
// 极简面板：大字档位 + 滑块（Lower / Higher）+ 下拉选择模型。
// 模型列表来自 DSH 自己的 modelDirectories（与官方模型选择器同一份数据），
// 切换也走它的 select()，拿不到时退回 sessionController。

export const name = 'dsh-go-model-effort'

const EFFORT_ORDER = ['off', 'low', 'high', 'max']
const FALLBACK = ['off', 'low', 'high', 'max']
const LABELS = { off: 'OFF', low: 'LOW', high: 'HIGH', max: 'MAX' }
const label = (id) => LABELS[id] || String(id || '').toUpperCase()
const keyOf = (provider, model) => `${provider}/${model}`

export function apply(ctx) {
  const states = new Map() // sessionId -> { provider, model, effort }
  const emits = new Map() // sessionId -> emit
  const pending = new Map()

  const directoryService = () => ctx.get('modelDirectories') ?? ctx.get('modelDirectory')
  const memberNames = (obj) => {
    if (!obj) return []
    const out = new Set()
    try { for (const k of Object.keys(obj)) out.add(k) } catch {}
    try {
      let pr = Object.getPrototypeOf(obj), d = 0
      while (pr && pr !== Object.prototype && d < 3) {
        for (const k of Object.getOwnPropertyNames(pr)) out.add(k)
        pr = Object.getPrototypeOf(pr); d += 1
      }
    } catch {}
    return [...out].filter((k) => k !== 'constructor')
  }
  const READ_ONLY = /^(list|get|read|fetch|find|all|available|supported|catalog|models?)/i
  const WRITEISH = /(set|select|update|add|remove|delete|save|write|create|patch|apply|reset)/i
  let report = []

  const probeServices = async () => {
    report = []
    const keys = ['llm', 'models', 'agentDefaultModel', 'webController', 'stateController', 'agents', 'plugins', 'settings', 'remote', 'typert']
    for (const k of keys) {
      let svc = null
      try { svc = ctx.get(k) } catch {}
      if (!svc) continue
      const names = memberNames(svc)
      report.push(`${k}: ${names.slice(0, 12).join(',') || '(空)'}`)
      for (const n of names) {
        if (!/model|catalog|provider/i.test(n) || !READ_ONLY.test(n) || WRITEISH.test(n)) continue
        try {
          const r = await svc[n](new AbortController().signal)
          if (r && (Array.isArray(r.models) || Array.isArray(r.groups) || Array.isArray(r.providers))) {
            return r
          }
        } catch {}
      }
    }
    return null
  }
  const controller = () => ctx.get('sessionController')

  // 正式接口：宿主 llm 服务。listProviders → 每个 provider 的 listModels，
  // 再用 resolveModelInfo 拿 reasoning.efforts —— 这就是 DSH 自己的模型列表。
  const catalogFromLlm = async () => {
    const llm = ctx.get('llm')
    if (!llm || typeof llm.listProviders !== 'function') return null
    let providers = []
    try {
      providers = llm.listProviders() ?? []
    } catch (e) {
      ctx.logger?.warn?.(`[model-effort] llm.listProviders 失败：${e?.message ?? e}`)
      return null
    }
    const groups = []
    for (const p of providers) {
      const pid = p?.id ?? p?.provider
      if (!pid) continue
      let models = []
      try {
        models = (await llm.listModels?.(pid)) ?? []
      } catch (e) {
        ctx.logger?.warn?.(`[model-effort] llm.listModels(${pid}) 失败：${e?.message ?? e}`)
        continue
      }
      const list = []
      for (const m of models) {
        let efforts = []
        let def
        try {
          const info = (await llm.resolveModelInfo?.(pid, m.id)) ?? null
          efforts = (info?.reasoning?.efforts ?? [])
            .map((e) => (typeof e === 'string' ? e : e?.id))
            .filter(Boolean)
          def = info?.reasoning?.defaultEffort ?? info?.defaultEffort
        } catch {}
        list.push({ id: m.id, name: m.name ?? m.id, efforts, defaultEffort: def })
      }
      if (list.length) groups.push({ id: pid, name: p.name ?? pid, models: list })
    }
    if (!groups.length) return null
    return groups
  }

  // 从会话日志读当前选择
  const selectionFromSessions = async (sessionId) => {
    const sc = controller()
    if (!sc) return null
    try {
      const listed = await sc.list({}, new AbortController().signal)
      const item = (listed?.items ?? []).find((i) => i.sessionId === sessionId)
      const v = item?.projections?.values?.modelSelection
      const pick = v?.next ?? v?.lastUsed
      if (pick?.provider && pick?.model) {
        return { provider: pick.provider, model: pick.model, effort: pick.reasoningEffort }
      }
    } catch (e) {
      ctx.logger?.warn?.(`[model-effort] 读取会话选择失败：${e?.message ?? e}`)
    }
    return null
  }

  const readDirectory = async (sessionId) => {
    const svc = directoryService()
    if (!svc || typeof svc.directoryFor !== 'function') return null
    let dir = null
    try {
      dir = svc.directoryFor(sessionId)
    } catch (e) {
      ctx.logger?.warn?.(`[model-effort] directoryFor 失败：${e?.message ?? e}`)
      return null
    }
    if (!dir) return null
    try {
      await dir.load?.()
    } catch (e) {
      ctx.logger?.warn?.(`[model-effort] 模型目录 load 失败：${e?.message ?? e}`)
    }
    const store = dir.store ?? dir
    let snap = null
    try {
      snap = typeof store.getSnapshot === 'function' ? store.getSnapshot() : store.snapshot ?? store.value ?? store
    } catch {}
    if (!snap || !Array.isArray(snap.groups)) return null
    return { dir, snap }
  }

  const groupsOf = (snap) =>
    (snap.groups ?? []).map((g) => ({
      id: g.id,
      name: g.name ?? g.id,
      models: (g.models ?? []).map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        efforts: (m.reasoning?.efforts ?? m.efforts ?? [])
          .map((e) => (typeof e === 'string' ? e : e?.id))
          .filter(Boolean),
        defaultEffort: m.reasoning?.defaultEffort ?? m.defaultEffort,
      })),
    }))

  const loadState = async (sessionId) => {
    const llmGroups = await catalogFromLlm()
    if (llmGroups) {
      const sel = await selectionFromSessions(sessionId)
      return {
        source: 'llm',
        groups: llmGroups,
        provider: sel?.provider ?? llmGroups[0]?.id,
        model: sel?.model ?? llmGroups[0]?.models?.[0]?.id,
        effort: sel?.effort,
      }
    }

    const fromDir = await readDirectory(sessionId)
    if (fromDir) {
      const snap = fromDir.snap
      const selection = snap.pending ?? snap.current ?? {}
      return {
        source: 'modelDirectories',
        groups: groupsOf(snap),
        provider: selection.provider,
        model: selection.model,
        effort: selection.reasoningEffort,
        dir: fromDir.dir,
      }
    }

    // 先扫一遍宿主上可能给模型清单的服务
    const probed = await probeServices()
    if (probed) {
      let groups = groupsOf({ groups: probed.groups ?? probed.providers ?? [] })
      if (!groups.length && Array.isArray(probed.models)) {
        const map = new Map()
        for (const m of probed.models) {
          if (typeof m === 'string') continue
          const pid = m.provider ?? m.providerId ?? 'default'
          if (!map.has(pid)) map.set(pid, { id: pid, name: pid, models: [] })
          map.get(pid).models.push({
            id: m.id ?? m.model,
            name: m.name ?? m.id ?? m.model,
            efforts: m.efforts ?? m.reasoning?.efforts ?? [],
            defaultEffort: m.defaultEffort ?? m.reasoning?.defaultEffort,
          })
        }
        groups = [...map.values()]
      }
      return {
        source: 'probe',
        groups,
        provider: probed.default?.provider ?? null,
        model: probed.default?.model ?? null,
        effort: undefined,
      }
    }

    // 后备：直接问会话控制器
    const sc = controller()
    const groups = []
    let provider = null
    let model = null
    let effort = null
    if (sc) {
      try {
        const listed = await sc.list({}, new AbortController().signal)
        for (const item of listed?.items ?? []) {
          const v = item?.projections?.values?.modelSelection
          const pick = v?.next ?? v?.lastUsed
          if (!pick?.provider || !pick?.model) continue
          if (!groups.find((g) => g.id === pick.provider)) {
            groups.push({ id: pick.provider, name: pick.provider, models: [] })
          }
          const g = groups.find((x) => x.id === pick.provider)
          if (!g.models.find((m) => m.id === pick.model)) g.models.push({ id: pick.model, name: pick.model, efforts: [] })
          if (item.sessionId === sessionId) {
            provider = pick.provider
            model = pick.model
            effort = pick.reasoningEffort
          }
        }
      } catch (e) {
        ctx.logger?.warn?.(`[model-effort] 读取会话失败：${e?.message ?? e}`)
      }
    }
    return { source: 'sessions', groups, provider, model, effort }
  }

  const effortsFor = (st) => {
    const g = st.groups.find((x) => x.id === st.provider)
    const m = g?.models.find((x) => x.id === st.model)
    const ids = (m?.efforts ?? []).filter((id) => EFFORT_ORDER.includes(id))
    if (ids.length >= 2) return EFFORT_ORDER.filter((id) => ids.includes(id))
    const merged = new Set([...FALLBACK, ...(ids.length ? ids : [])])
    if (st.effort) merged.add(st.effort)
    return EFFORT_ORDER.filter((id) => merged.has(id))
  }

  const normalized = (st) => {
    const list = effortsFor(st)
    const def = (() => {
      const g = st.groups.find((x) => x.id === st.provider)
      return g?.models.find((x) => x.id === st.model)?.defaultEffort
    })()
    let effort = st.effort
    if (!effort || !list.includes(effort)) effort = def && list.includes(def) ? def : list.includes('high') ? 'high' : list[list.length - 1]
    return { ...st, effort, efforts: list }
  }

  const ensureState = (sessionId) => {
    if (states.has(sessionId)) return Promise.resolve(states.get(sessionId))
    if (pending.has(sessionId)) return pending.get(sessionId)
    const task = loadState(sessionId)
      .then((st) => {
        const s = normalized(st)
        states.set(sessionId, s)
        return s
      })
      .catch((e) => {
        ctx.logger?.warn?.(`[model-effort] 读取状态失败：${e?.message ?? e}`)
        const s = { source: 'none', groups: [], provider: null, model: null, effort: 'high', efforts: FALLBACK }
        states.set(sessionId, s)
        return s
      })
    pending.set(sessionId, task)
    return task.finally(() => pending.delete(sessionId))
  }

  const emitForm = (sessionId, st) => {
    const s = normalized(st)
    const idx = Math.max(0, s.efforts.indexOf(s.effort))
    emits.get(sessionId)?.({
      form: {
        effort: idx,
        effortLabel: label(s.effort),
        model: s.provider && s.model ? keyOf(s.provider, s.model) : '',
      },
    })
  }

  // 提交：优先进 modelDirectories 的 select（与官方选择器同一个写入），否则退回 sessionController
  const commit = async (sessionId, patch) => {
    const cur = await ensureState(sessionId)
    const next = normalized({ ...cur, ...patch })
    let ok = false
    if (cur.dir && typeof cur.dir.select === 'function') {
      ok = true
      await cur.dir.select({
        provider: next.provider,
        model: next.model,
        reasoningEffort: next.effort,
      })
    }
    if (!ok) {
      const sc = controller()
      if (!sc) throw new Error('这个主机没有会话控制器')
      const result = await sc.selectModel({
        sessionId,
        provider: next.provider,
        model: next.model,
        reasoningEffort: next.effort,
      })
      if (result && result.ok === false) {
        throw new Error(result.error?.message || result.error?.code || '切换失败')
      }
    }
    states.set(sessionId, next)
    return next
  }

  const placeholder = () => ({
    v: 2,
    type: 'stack',
    accent: 'app',
    title: '模型与推理',
    children: [{ type: 'text', text: '正在读取模型…' }],
  })

  const render = (sessionId) => {
    const raw = states.get(sessionId)
    if (!raw) return placeholder()
    const s = normalized(raw)
    const max = Math.max(0, s.efforts.length - 1)
    const options = []
    for (const g of s.groups) {
      for (const m of g.models) options.push({ label: m.name, value: keyOf(g.id, m.id) })
    }
    return {
      v: 2,
      type: 'stack',
      accent: 'app',
      title: '模型与推理',
      style: { gap: 'S' },
      children: [
        {
          type: 'text',
          text: { $: 'data.form.effortLabel' },
          style: { size: 'display', weight: 'bold', color: 'accent', align: 'center' },
        },
        ...(max >= 1
          ? [
              {
                type: 'slider',
                label: '思考强度',
                bind: 'data.form.effort',
                min: 0,
                max,
                step: 1,
                onChange: 'effort-change',
              },
            ]
          : [{ type: 'text', text: '这个模型只有一个档位。', style: { size: 'caption', color: 'gray' } }]),
        {
          type: 'row',
          children: [
            { type: 'text', text: 'Lower', style: { size: 'caption', color: 'gray' } },
            { type: 'spacer', size: 'M' },
            { type: 'text', text: 'Higher', style: { size: 'caption', color: 'gray' } },
          ],
        },
        { type: 'divider' },
        { type: 'text', text: '选择模型', style: { size: 'caption', color: 'gray' } },
        ...(options.length
          ? [
              {
                type: 'select',
                label: '模型',
                bind: 'data.form.model',
                options,
                onChange: 'model-change',
              },
            ]
          : [{ type: 'text', text: '没读到模型列表。', style: { size: 'caption', color: 'gray' } }]),
        ...(options.length < 2 && report.length
          ? [{ type: 'text', text: `体检：${report.join(' | ').slice(0, 420)}`, style: { size: 'caption', color: 'gray' } }]
          : []),
      ],
    }
  }

  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.on('open-model-effort', () => ({ open: 'panel:model-effort' }))

    ctx.dshGo.panel('model-effort', {
      view: (scope) => {
        const s = states.get(scope.sessionId)
        if (!s) {
          ensureState(scope.sessionId)
            .then((st) => {
              emitForm(scope.sessionId, st)
              ctx.dshGo.refresh('model-effort', scope)
            })
            .catch(() => {})
        } else {
          emitForm(scope.sessionId, s)
        }
        return render(scope.sessionId)
      },

      data: (scope, emit) => {
        emits.set(scope.sessionId, emit)
        let alive = true
        states.delete(scope.sessionId)
        ensureState(scope.sessionId)
          .then((st) => {
            if (!alive) return
            emitForm(scope.sessionId, st)
            ctx.dshGo.refresh('model-effort', scope)
          })
          .catch(() => {})
        return () => {
          alive = false
          emits.delete(scope.sessionId)
        }
      },

      actions: {
        'effort-change': (scope, event) => {
          const idx = Math.max(0, Math.round(Number(event.value?.value) || 0))
          const cur = states.get(scope.sessionId)
          if (!cur) return {}
          const list = normalized(cur).efforts
          const want = list[Math.min(list.length - 1, idx)]
          if (want && want !== cur.effort) {
            states.set(scope.sessionId, { ...cur, effort: want })
            commit(scope.sessionId, { effort: want }).catch((e) =>
              ctx.logger?.warn?.(`[model-effort] 调档位失败：${e?.message ?? e}`),
            )
          }
          return { patch: { form: { effortLabel: label(want) } } }
        },

        'model-change': (scope, event) => {
          const key = String(event.value?.value ?? '')
          const slash = key.indexOf('/')
          if (slash <= 0) throw new Error('没有拿到模型')
          const provider = key.slice(0, slash)
          const model = key.slice(slash + 1)
          commit(scope.sessionId, { provider, model, effort: undefined })
            .then((next) => {
              emitForm(scope.sessionId, next)
              ctx.dshGo.refresh('model-effort', scope)
            })
            .catch((e) => ctx.logger?.warn?.(`[model-effort] 切模型失败：${e?.message ?? e}`))
          return { toast: '已切换模型' }
        },
      },
    })
  })
}
