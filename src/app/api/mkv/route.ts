import { isVideoUrl } from '@/lib/videoUrl'

export async function POST(request: Request) {
  const origin = request.headers.get('origin')
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host') ||
      !request.headers.get('content-type')?.startsWith('application/json')) {
    return new Response(null, { status: 403 })
  }
  const { source, start, end } = await request.json().catch(() => null) ?? {}
  if (typeof source !== 'string' || !isVideoUrl(source) ||
      !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end < start || end - start >= 4194304) {
    return new Response(null, { status: 400 })
  }

  const url = new URL(source)
  if (url.origin !== 'https://megadl.boats' || !/^\/download\/[^/]+\.mkv$/i.test(url.pathname)) {
    return new Response(null, { status: 403 })
  }
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' },
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
    redirect: 'manual',
    cache: 'no-store',
  })
  const range = response.headers.get('content-range') || ''
  if (response.status !== 206 || !range.startsWith(`bytes ${start}-${end}/`) ||
      Number(response.headers.get('content-length')) !== end - start + 1) {
    await response.body?.cancel()
    return new Response(null, { status: 502 })
  }
  return new Response(response.body, { headers: {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'private, no-store',
    'X-File-Size': range.split('/')[1],
    'X-Content-Type-Options': 'nosniff',
  } })
}
