import {
  AppendOnlyStreamTarget, CustomSource, EncodedAudioPacketSource, EncodedPacketSink,
  EncodedVideoPacketSource, Input, MATROSKA, MP4, Mp4OutputFormat, Output,
} from 'mediabunny'

async function readRange(source: string, start: number, end: number, signal: AbortSignal) {
  const response = await fetch('/api/mkv', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, start, end }),
    signal,
  })
  if (!response.ok) throw new Error('El proveedor rechazó la lectura del MKV. Comprueba si el enlace sigue activo.')
  return response
}

function mp4Input(url: string, signal: AbortSignal) {
  return new Input({
    formats: [MP4],
    source: new CustomSource({
      prefetchProfile: 'network',
      async getSize() {
        const response = await fetch(url, { method: 'HEAD', signal })
        const size = Number(response.headers.get('Content-Length'))
        if (!response.ok || !size) throw new Error('No se pudo consultar el MP4.')
        return size
      },
      async read(start, end) {
        const response = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal })
        if (response.status !== 206) {
          await response.body?.cancel()
          throw new Error('El proveedor no admite lectura por fragmentos.')
        }
        return new Uint8Array(await response.arrayBuffer())
      },
    }),
  })
}

export async function mp4Languages(url: string, signal: AbortSignal) {
  const input = mp4Input(url, signal)
  try {
    const tracks = await input.getAudioTracks()
    if (tracks.length < 2 || await (await input.getPrimaryVideoTrack())?.getCodec() !== 'avc') return []
    if (!(await Promise.all(tracks.map(t => t.getCodec()))).every(codec => codec === 'aac')) return []
    return await Promise.all(tracks.map(t => t.getLanguageCode()))
  } finally {
    input.dispose()
  }
}

export async function attachMkv(video: HTMLVideoElement, source: string, signal: AbortSignal, mp4Track?: number) {
  const Managed = (window as Window & { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource
  const Media = window.MediaSource || Managed
  if (!Media) throw new Error('Este navegador no admite reproducción MKV por fragmentos.')
  const media = new Media()
  const objectUrl = URL.createObjectURL(media)
  const input = mp4Track !== undefined ? mp4Input(source, signal) : new Input({
    formats: [MATROSKA],
    source: new CustomSource({
      prefetchProfile: 'network',
      async getSize() {
        const response = await readRange(source, 0, 0, signal)
        await response.arrayBuffer()
        return Number(response.headers.get('X-File-Size'))
      },
      async read(start, end) {
        const bytes = new Uint8Array(end - start)
        for (let offset = start; offset < end; offset += 4194304) {
          const last = Math.min(offset + 4194304, end) - 1
          const response = await readRange(source, offset, last, signal)
          bytes.set(new Uint8Array(await response.arrayBuffer()), offset - start)
        }
        return bytes
      },
    }),
  })
  signal.addEventListener('abort', () => {
    input.dispose()
    URL.revokeObjectURL(objectUrl)
    video.disableRemotePlayback = false
    if (video.src === objectUrl) video.removeAttribute('src')
  }, { once: true })
  const opened = new Promise<void>(resolve => media.addEventListener('sourceopen', () => resolve(), { once: true }))
  if (Media === Managed) video.disableRemotePlayback = true
  video.src = objectUrl
  await opened
  const picture = await input.getPrimaryVideoTrack()
  const tracks = await input.getAudioTracks()
  const sound = mp4Track !== undefined ? tracks[mp4Track] : tracks.find(track => track.codec === 'aac')
  if (!picture || await picture.getCodec() !== 'avc') throw new Error('Este archivo necesita video H.264.')
  const videoConfig = await picture.getDecoderConfig()
  const audioConfig = await sound?.getDecoderConfig()
  if (!videoConfig || !sound || !audioConfig) throw new Error('Se necesita una pista de audio AAC y video H.264.')
  const duration = await input.getDurationFromMetadata() ?? await input.computeDuration()
  const mime = `video/mp4; codecs="${videoConfig.codec},${audioConfig.codec}"`
  if (!Media.isTypeSupported(mime)) throw new Error('Los códecs del archivo no son compatibles con este dispositivo.')
  const buffer = media.addSourceBuffer(mime)
  media.duration = duration
  const videoSink = new EncodedPacketSink(picture)
  const audioSink = new EncodedPacketSink(sound)
  let restart = false
  let resume: (() => void) | undefined
  video.addEventListener('seeking', () => {
    for (let i = 0; i < buffer.buffered.length; i++) {
      if (buffer.buffered.start(i) <= video.currentTime && video.currentTime < buffer.buffered.end(i)) return
    }
    restart = true
    resume?.()
  }, { signal })

  async function update(operation: () => void) {
    signal.throwIfAborted()
    operation()
    await new Promise<void>((resolve, reject) => {
      buffer.addEventListener('updateend', () => {
        if (video.error) reject(new Error('El navegador rechazó el fragmento de video.'))
        else resolve()
      }, { once: true })
    })
  }

  do {
    restart = false
    const start = video.currentTime > 0
      ? await videoSink.getKeyPacket(video.currentTime) ?? await videoSink.getFirstPacket()
      : await videoSink.getFirstPacket()
    if (!start) throw new Error('El archivo no contiene fotogramas reproducibles.')
    const firstAudio = video.currentTime > 0
      ? await audioSink.getPacket(start.timestamp) ?? await audioSink.getFirstPacket()
      : await audioSink.getFirstPacket()
    if (!firstAudio) throw new Error('No se encontró audio.')
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 2 }),
      target: new AppendOnlyStreamTarget(new WritableStream({
        async write(chunk) {
          if (!restart) await update(() => buffer.appendBuffer(new Uint8Array(chunk)))
        },
      })),
    })
    const v = new EncodedVideoPacketSource('avc')
    const a = new EncodedAudioPacketSource('aac')
    output.addVideoTrack(v)
    output.addAudioTrack(a)
    await output.start()
    const audio = audioSink.packets(firstAudio)
    let next = await audio.next()
    for await (const packet of videoSink.packets(start)) {
      while (!restart && packet.timestamp > video.currentTime + 24) {
        signal.throwIfAborted()
        await new Promise(resolve => setTimeout(resolve, 300))
      }
      if (restart) break
      if (video.currentTime > 45 && buffer.buffered.length && buffer.buffered.start(0) < video.currentTime - 45) {
        await update(() => buffer.remove(0, video.currentTime - 20))
      }
      while (!next.done && next.value.timestamp <= packet.timestamp + 0.1) {
        await a.add(next.value, { decoderConfig: audioConfig })
        next = await audio.next()
      }
      await v.add(packet, { decoderConfig: videoConfig })
    }
    await audio.return()
    if (!restart) {
      await output.finalize()
      if (!restart) {
        media.endOfStream()
        await new Promise<void>(resolve => {
          resume = resolve
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
        resume = undefined
        if (signal.aborted) return
      }
    } else {
      await output.cancel()
    }
    if (restart) {
      if (media.readyState === 'ended') media.duration = duration
      buffer.abort()
      if (buffer.buffered.length) await update(() => buffer.remove(0, duration))
    }
  } while (restart && !signal.aborted)
}
