'use server'

import { prisma } from './prisma'
import { z } from 'zod'

import { isVideoUrl } from './videoUrl'

const videoUrlSchema = z.string().refine(isVideoUrl)

export async function createRoom(formData: FormData): Promise<{ roomId: string } | { error: string }> {
  const result = videoUrlSchema.safeParse(formData.get('videoUrl'))

  if (!result.success) {
    return { error: 'Pega un enlace directo a un video MP4, MKV o sin extensión.' }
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
