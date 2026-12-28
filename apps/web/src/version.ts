export function startVersionRefresh(): void {
  if (location.pathname.startsWith('/login')) return
  let baseline: string | null = null
  const check = async () => {
    try {
      const res = await fetch('/api/version', { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as { buildId?: string }
      const buildId = data.buildId || ''
      if (!buildId) return
      if (baseline == null) baseline = buildId
      else if (buildId !== baseline) location.reload()
    } catch {}
  }
  void check()
  setInterval(check, 60_000)
}
