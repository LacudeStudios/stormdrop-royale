"""
Small helper for building Blender shader node graphs from Python.

Every function takes either a socket or a plain number/tuple and returns an
output socket, so graphs read like expressions:

    g = Graph(material.node_tree)
    n = g.noise(scale=4, detail=6)
    col = g.ramp(n, [(0.3, (0.2, 0.3, 0.1)), (0.7, (0.4, 0.5, 0.2))])

Tileable textures: `g.torus()` maps the 0..1 UV square onto a flat torus in
4D, so any 4D noise/voronoi sampled through it repeats seamlessly in U and V.
"""
import math
import bpy

TAU = math.tau


def _is_socket(v):
    return isinstance(v, bpy.types.NodeSocket)


class Graph:
    def __init__(self, nt: bpy.types.NodeTree):
        self.nt = nt
        self._uv = None
        self._torus = {}

    # -- plumbing ---------------------------------------------------------
    def node(self, kind: str, **props):
        n = self.nt.nodes.new(kind)
        for k, v in props.items():
            setattr(n, k, v)
        return n

    def feed(self, sock, value):
        if value is None:
            return
        if _is_socket(value):
            self.nt.links.new(value, sock)
        else:
            if isinstance(value, (tuple, list)) and len(value) == 3 and sock.type == 'RGBA':
                value = (*value, 1.0)
            sock.default_value = value

    # -- scalar / vector math ----------------------------------------------
    def math(self, op, a, b=None, c=None, clamp=False):
        n = self.node('ShaderNodeMath', operation=op, use_clamp=clamp)
        self.feed(n.inputs[0], a)
        if b is not None:
            self.feed(n.inputs[1], b)
        if c is not None:
            self.feed(n.inputs[2], c)
        return n.outputs[0]

    def add(self, a, b): return self.math('ADD', a, b)
    def sub(self, a, b): return self.math('SUBTRACT', a, b)
    def mul(self, a, b): return self.math('MULTIPLY', a, b)
    def madd(self, a, b, c): return self.math('MULTIPLY_ADD', a, b, c)

    def lerp(self, a, b, t):
        # a + (b - a) * t
        return self.madd(self.sub(b, a), t, a)

    def smooth(self, e0, e1, x):
        """smoothstep(e0, e1, x) via Map Range."""
        n = self.node('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP')
        self.feed(n.inputs['Value'], x)
        self.feed(n.inputs['From Min'], e0)
        self.feed(n.inputs['From Max'], e1)
        return n.outputs['Result']

    def remap(self, x, a0, a1, b0=0.0, b1=1.0, clamp=True):
        n = self.node('ShaderNodeMapRange', clamp=clamp)
        self.feed(n.inputs['Value'], x)
        self.feed(n.inputs['From Min'], a0)
        self.feed(n.inputs['From Max'], a1)
        self.feed(n.inputs['To Min'], b0)
        self.feed(n.inputs['To Max'], b1)
        return n.outputs['Result']

    def combine(self, x, y, z):
        n = self.node('ShaderNodeCombineXYZ')
        self.feed(n.inputs[0], x)
        self.feed(n.inputs[1], y)
        self.feed(n.inputs[2], z)
        return n.outputs[0]

    def separate(self, v):
        n = self.node('ShaderNodeSeparateXYZ')
        self.feed(n.inputs[0], v)
        return n.outputs[0], n.outputs[1], n.outputs[2]

    def vadd(self, a, b):
        n = self.node('ShaderNodeVectorMath', operation='ADD')
        self.feed(n.inputs[0], a)
        self.feed(n.inputs[1], b)
        return n.outputs[0]

    # -- coordinates -------------------------------------------------------
    def uv(self):
        if self._uv is None:
            tc = self.node('ShaderNodeTexCoord')
            u, v, _ = self.separate(tc.outputs['UV'])
            self._uv = (u, v)
        return self._uv

    def torus(self, ru=1.0, rv=1.0, offset=(0.0, 0.0, 0.0, 0.0), u=None, v=None):
        """(vector, w) on a flat 4D torus: noise sampled here tiles in U and V.
        ru/rv stretch the pattern (rv > ru squashes features along V)."""
        if u is None or v is None:
            u, v = self.uv()
        key = (ru, rv, offset, id(u), id(v))
        if key in self._torus:
            return self._torus[key]
        au = self.mul(u, TAU)
        av = self.mul(v, TAU)
        x = self.madd(self.math('COSINE', au), ru, offset[0])
        y = self.madd(self.math('SINE', au), ru, offset[1])
        z = self.madd(self.math('COSINE', av), rv, offset[2])
        w = self.madd(self.math('SINE', av), rv, offset[3])
        out = (self.combine(x, y, z), w)
        self._torus[key] = out
        return out

    # -- textures ------------------------------------------------------------
    def noise(self, scale=1.0, detail=4.0, rough=0.5, distortion=0.0, lac=2.0,
              ru=1.0, rv=1.0, seed=0.0, coord=None, kind='FBM'):
        """Tileable fractal noise (0..1, centred on 0.5). `scale` ~ features per tile / 6.3."""
        vec, w = coord if coord else self.torus(ru, rv, (seed * 7.1, seed * 3.3, seed * 5.7, seed * 1.9))
        n = self.node('ShaderNodeTexNoise', noise_dimensions='4D', noise_type=kind)
        self.feed(n.inputs['Vector'], vec)
        self.feed(n.inputs['W'], w)
        self.feed(n.inputs['Scale'], scale)
        self.feed(n.inputs['Detail'], detail)
        self.feed(n.inputs['Roughness'], rough)
        self.feed(n.inputs['Lacunarity'], lac)
        self.feed(n.inputs['Distortion'], distortion)
        return n.outputs['Fac']

    def voronoi(self, scale=1.0, feature='F1', metric='EUCLIDEAN', rand=1.0, ru=1.0, rv=1.0,
                seed=0.0, coord=None, detail=0.0, output='Distance'):
        vec, w = coord if coord else self.torus(ru, rv, (seed * 2.3, seed * 9.1, seed * 4.4, seed * 6.6))
        n = self.node('ShaderNodeTexVoronoi', voronoi_dimensions='4D', feature=feature, distance=metric)
        self.feed(n.inputs['Vector'], vec)
        self.feed(n.inputs['W'], w)
        self.feed(n.inputs['Scale'], scale)
        self.feed(n.inputs['Randomness'], rand)
        if 'Detail' in n.inputs:
            self.feed(n.inputs['Detail'], detail)
        return n.outputs[output]

    def white(self, x, y=0.0, z=0.0, seed=0.0):
        """Hash of (x, y, z) -> 0..1. Use with integer cell indices."""
        n = self.node('ShaderNodeTexWhiteNoise', noise_dimensions='4D')
        self.feed(n.inputs['Vector'], self.combine(x, y, z))
        self.feed(n.inputs['W'], seed)
        return n.outputs['Value']

    # -- colour --------------------------------------------------------------
    def ramp(self, fac, stops, interp='LINEAR'):
        n = self.node('ShaderNodeValToRGB')
        cr = n.color_ramp
        cr.interpolation = interp
        while len(cr.elements) > 1:
            cr.elements.remove(cr.elements[-1])
        for i, (pos, col) in enumerate(stops):
            el = cr.elements[0] if i == 0 else cr.elements.new(pos)
            el.position = pos
            el.color = (*col, 1.0) if len(col) == 3 else col
        self.feed(n.inputs['Fac'], fac)
        return n.outputs['Color']

    def mix(self, a, b, t, blend='MIX'):
        n = self.node('ShaderNodeMix', data_type='RGBA', blend_type=blend, clamp_factor=True)
        self.feed(n.inputs['Factor'], t)
        self.feed(n.inputs[6], a)  # A (colour)
        self.feed(n.inputs[7], b)  # B (colour)
        return n.outputs[2]

    def rgb(self, r, g, b):
        n = self.node('ShaderNodeRGB')
        n.outputs[0].default_value = (r, g, b, 1.0)
        return n.outputs[0]

    def hsv(self, color, h=0.5, s=1.0, v=1.0):
        n = self.node('ShaderNodeHueSaturation')
        self.feed(n.inputs['Hue'], h)
        self.feed(n.inputs['Saturation'], s)
        self.feed(n.inputs['Value'], v)
        self.feed(n.inputs['Color'], color)
        return n.outputs['Color']

    def brightness(self, color, factor):
        """color * factor (factor may be a socket)."""
        n = self.node('ShaderNodeVectorMath', operation='SCALE')
        self.feed(n.inputs[0], color)
        self.feed(n.inputs['Scale'], factor)
        return n.outputs[0]


def cells(g: Graph, coord, count: int, offset=None):
    """Periodic cell index and local 0..1 position along one axis.
    coord: 0..1 socket; count: cells per tile; offset: per-row shift in cells (socket or float)."""
    x = g.mul(coord, count)
    if offset is not None:
        x = g.add(x, offset)
    idx = g.math('FLOORED_MODULO', g.math('FLOOR', x), count)
    local = g.math('FRACT', x)
    return idx, local


def edge_mask(g: Graph, local, width_lo, width_hi=None, soft=0.15):
    """1 inside a cell, falling to 0 within `width` of either edge (local is 0..1)."""
    width_hi = width_lo if width_hi is None else width_hi
    lo = g.smooth(width_lo * (1 - soft), width_lo * (1 + soft) + 1e-4, local)
    hi = g.smooth(width_hi * (1 - soft), width_hi * (1 + soft) + 1e-4, g.sub(1.0, local))
    return g.mul(lo, hi)
