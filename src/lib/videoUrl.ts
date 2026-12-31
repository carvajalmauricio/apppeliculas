export function isVideoUrl(value: string): boolean {
  if (value.length > 8192 || !/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    if (url.username || url.password) return false
    const filename = url.pathname.split('/').pop() || ''
    return /\.(mp4|mkv)$/i.test(filename) || !filename.includes('.')
  } catch {
    return false
  }
}

export function normalizeVideoUrl(value: string): string {
  const trimmed = value.trim()
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}
