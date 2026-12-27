/** Fixed Blender adapter. Never interpolate input, open a project, or execute scene text.
 * The working directory is a fresh private directory, not the user's workspace. */
export const BLENDER_RENDER_SCRIPT = String.raw`
import bpy, json, math, os
from mathutils import Matrix, Vector

if bpy.app.version < (4, 2, 0) or bpy.app.online_access:
    raise RuntimeError('Requires offline Blender 4.2 or newer')
with open('scene.json', encoding='utf-8') as f:
    data = json.load(f)
settings = data['blender']
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 12
scene.cycles.max_bounces = 4
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = 960, 720
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.render.image_settings.color_depth = '8'
scene.unit_settings.system = 'METRIC'
scene.world = bpy.data.worlds.new('Studio')
scene.world.use_nodes = True

# Convert sRGB to scene-linear RGB before assigning shader values.
def rgb(value):
    def linear(n):
        return n/12.92 if n <= .04045 else ((n+.055)/1.055)**2.4
    return [linear(int(value[i:i+2], 16)/255) for i in (1,3,5)] + [1.0]

background = data.get('background', '#EDF0F4')
sky = scene.world.node_tree.nodes.get('Background')
sky.inputs['Color'].default_value = rgb(background)
sky.inputs['Strength'].default_value = .55
materials = {}
def finish(obj, color, rough=.56, metal=0):
    key = (color, rough, metal)
    if key not in materials:
        mat = bpy.data.materials.new(color)
        mat.use_nodes = True
        mat.diffuse_color = rgb(color)
        shader = mat.node_tree.nodes.get('Principled BSDF')
        shader.inputs['Base Color'].default_value = mat.diffuse_color
        shader.inputs['Roughness'].default_value = rough
        shader.inputs['Metallic'].default_value = metal
        materials[key] = mat
    obj.data.materials.append(materials[key])

# Three.js uses intrinsic XYZ rotations. Convert Y-up to Blender Z-up once,
# retaining editable object origins, dimensions in metres and real bevels.
up = Matrix.Rotation(math.pi/2, 4, 'X')
points = []
for obj in data['objects']:
    kind = obj['shape']
    if kind == 'box':
        bpy.ops.mesh.primitive_cube_add(size=1)
    elif kind == 'sphere':
        bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=32, radius=.5)
    elif kind == 'cylinder':
        bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=.5, depth=1)
    elif kind == 'cone':
        bpy.ops.mesh.primitive_cone_add(vertices=64, radius1=.5, radius2=0, depth=1)
    elif kind == 'torus':
        bpy.ops.mesh.primitive_torus_add(major_segments=64, minor_segments=24, major_radius=.4, minor_radius=.1)
    else:
        raise ValueError('Unknown primitive')
    item = bpy.context.object
    item.name = obj.get('name') or kind.title()
    w,h,d = obj['size']
    item.data.transform(Matrix.Diagonal((w,d,5*h if kind=='torus' else h,1)))
    item.location = up @ Vector(obj['position'])
    rot = up.copy()
    for axis, angle in zip('XYZ', obj.get('rotation', [0,0,0])):
        rot = rot @ Matrix.Rotation(math.radians(angle), 4, axis)
    item.rotation_euler = (rot @ up.inverted()).to_euler()
    if kind != 'box':
        for face in item.data.polygons:
            face.use_smooth = len(face.vertices) <= 4
    if obj.get('bevel', 0) > 0:
        edge = item.modifiers.new('Edge radius', 'BEVEL')
        edge.width = min(w,h,d) * obj['bevel']
        edge.segments = 5
        edge.harden_normals = True
        item.modifiers.new('Normals', 'WEIGHTED_NORMAL')
    finish(item, obj['color'], obj.get('roughness', .56), obj.get('metalness', 0))
    bpy.context.view_layer.update()
    points.extend(item.matrix_world @ Vector(corner) for corner in item.bound_box)

lo = Vector([min(p[i] for p in points) for i in range(3)])
hi = Vector([max(p[i] for p in points) for i in range(3)])
center = (lo+hi)*.5
span = max(hi-lo)
if settings.get('floor', True):
    bpy.ops.mesh.primitive_plane_add(size=span*160, location=(center.x, center.y, lo.z-span*.0002))
    floor = bpy.context.object
    floor.name = 'Backdrop'
    finish(floor, background, .84)

view = settings.get('view', 'hero')
axis = Vector({'front':(0,-1,0), 'hero':(.9,-1.55,.85), 'left':(-1,0,0), 'top':(0,0,1)}[view]).normalized()
bpy.ops.object.camera_add(location=center+axis*span*4)
cam = scene.camera = bpy.context.object
cam.name = 'Presentation'
cam.data.type = 'ORTHO'
if view != 'top':
    cam.rotation_euler = (-axis).to_track_quat('-Z','Y').to_euler()
cam.data.clip_start, cam.data.clip_end = max(1e-6, span*.001), span*200
local = cam.rotation_euler.to_matrix().transposed()
projected = [local @ (p-center) for p in points]
cam.data.ortho_scale = 2.40*max(max(abs(p.x), abs(p.y)*4/3) for p in projected)

# Three softboxes: warm/cool key, neutral fill, back rim. Keep the same
# exposure from small objects to large room cutaways.
def softbox(name, offset, size, power, color):
    bpy.ops.object.light_add(type='AREA', location=center+Vector(offset)*span)
    light = bpy.context.object
    light.name = name
    light.rotation_euler = (center-light.location).to_track_quat('-Z','Y').to_euler()
    light.data.shape = 'DISK'
    light.data.size = span * size
    light.data.energy = power*span*span
    light.data.color = color

key = {'warm':(1,.63,.37), 'cool':(.52,.76,1), 'studio':(1,.94,.87)}[settings.get('lighting', 'studio')]
softbox('Key', (-1.2,-1.35,1.8), 1.4, 102, key)
softbox('Fill', (1.4,-.8,1.05), 1.8, 34, (.78,.88,1))
softbox('Rim', (.35,1.2,1.65), 1.1, 78, (1,.95,.90))
bpy.ops.object.select_all(action='DESELECT')
scene.render.filepath = '//presentation.png'
# Keep the local temp path out of the PNG File tag and the saved Shading
# workspace. Blender serializes the entire fixed-size directory buffer, even
# past its terminating NUL, so overwrite the previous value before shortening.
scene.render.use_stamp_filename = False
for screen in bpy.data.screens:
    for area in screen.areas:
        for space in area.spaces:
            if space.type == 'FILE_BROWSER' and space.params:
                space.params.directory = b'.' * len(space.params.directory)
                space.params.directory = b'//'
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath('presentation.blend'), compress=False)
bpy.ops.render.render(write_still=True)
`
