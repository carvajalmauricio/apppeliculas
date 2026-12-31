'use server'

import { prisma } from './prisma'
import { z } from 'zod'

const videoUrlSchema = z.string().url().refine((value) => {
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) && /\.mp4$/i.test(url.pathname)
})

export async function createRoom(formData: FormData): Promise<{ roomId: string } | { error: string }> {
  const result = videoUrlSchema.safeParse(formData.get('videoUrl'))

  if (!result.success) {
    return { error: 'Pega una URL http(s) directa a un archivo MP4.' }
  }

  try {
    const room = await prisma.room.create({
      data: { videoUrl: result.data },
      select: { id: true },
    })
    return { roomId: room.id }
  } catch (error) {
    console.error('Error al crear la sala:', error)
    return { error: 'No se pudo guardar la sala. Intenta de nuevo.' }
  }
}
