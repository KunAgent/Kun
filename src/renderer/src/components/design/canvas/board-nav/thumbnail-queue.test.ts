import { expect, it } from 'vitest'
import { ThumbnailQueue } from './thumbnail-queue'

it('limits 200 cold thumbnails to two slots, skips duplicates and cancels scrolled rows', () => {
  const queue = new ThumbnailQueue(2)
  const started: number[] = []
  const release = Array.from({ length: 200 }, (_, i) => queue.add(String(i >> 1), () => started.push(i)))
  expect(started).toEqual([0, 2])
  for (let i = 3; i < 199; i++) release[i]()
  release[2]()
  expect(started).toEqual([0, 2, 199])
  release[0]()
  expect(started).toEqual([0, 2, 199, 1])
})
