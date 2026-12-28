import type { Design3dScene } from './design-3d'

export const BLENDER_DOWNLOAD = 'https://www.blender.org/download/'
export const BLENDER_RECHECK_EVENT = 'kun:blender-recheck'
export type BlenderStatus = { engine: 'Blender' | 'Bforartists'; version: string } | null
export type BlenderPreview =
  | { ok: true; image: string; engine: string }
  | { ok: false; code: 'missing' | 'busy' | 'failed' }
export type BlenderExportRequest = { scene: Design3dScene; filename: string; format: 'blend' | 'png' }

/** A small studio still life for people who want to try the renderer before prompting. */
export const BLENDER_STARTER: Design3dScene = {
  version: 1,
  background: '#EBE3D8',
  blender: { view: 'hero', lighting: 'warm', floor: true },
  objects: [
    { name: 'Travertine', shape: 'box', size: [1.8, 0.10, 1.16], position: [0, 0.05, 0], bevel: 0.12, color: '#D2BCA8' },
    { name: 'Plinth', shape: 'cylinder', size: [0.77, 0.23, 0.77], position: [-0.29, 0.215, -0.06], bevel: 0.07, color: '#386361' },
    { name: 'Brass foot', shape: 'cylinder', size: [0.42, 0.055, 0.42], position: [-0.29, 0.3575, -0.06], metalness: 0.83, roughness: 0.26, bevel: 0.26, color: '#DBA863' },
    { name: 'Stem', shape: 'cylinder', size: [0.059, 0.61, 0.059], position: [-0.29, 0.69, -0.06], metalness: 0.94, roughness: 0.21, color: '#F5BD7F' },
    { name: 'Opal globe', shape: 'sphere', size: [0.53, 0.53, 0.53], position: [-0.29, 0.993, -0.06], color: '#FFF5D2', roughness: 0.28 },
    { name: 'Halo', shape: 'torus', size: [0.95, 0.047, 0.95], position: [-0.29, 1, -0.06], rotation: [0, 0, -14], metalness: 0.77, roughness: 0.19, color: '#DB9D59' },
    { name: 'Vessel', shape: 'sphere', size: [0.51, 0.54, 0.51], position: [0.426, 0.37, 0.05], color: '#B55437', roughness: 0.38 },
    { name: 'Lip', shape: 'torus', size: [0.25, 0.07, 0.25], position: [0.426, 0.65, 0.05], color: '#B55437' },
    { name: 'Neck', shape: 'cylinder', size: [0.23, 0.071, 0.23], position: [0.426, 0.62, 0.05], color: '#B55437' },
    { name: 'Stone', shape: 'sphere', size: [0.27, 0.18, 0.22], position: [0.19, 0.19, 0.375], color: '#496966' }
  ]
}
