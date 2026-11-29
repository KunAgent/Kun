package main

import "math"

type rectangle struct{ Left, Top, Right, Bottom int32 }
type geometry struct{ X, Y, Width, Height int32 }

// Electron reports an enclosing integer DIP rectangle. Converting its size back
// to pixels can add a pixel at either edge on a scaled monitor.
func electronPixelExtent(start, end int32, scale float64) float64 {
	inverse := 1 / float32(scale)
	first := math.Floor(float64(float32(start) * inverse))
	last := math.Ceil(float64(float32(end) * inverse))
	return math.Round((last - first) * scale)
}

func (g geometry) bindMonitor(r rectangle, scale float64) (geometry, bool) {
	width, height := int64(r.Right)-int64(r.Left), int64(r.Bottom)-int64(r.Top)
	if g.X != r.Left || g.Y != r.Top || g.Width <= 0 || g.Height <= 0 ||
		width <= 0 || height <= 0 || width > math.MaxInt32 || height > math.MaxInt32 {
		return geometry{}, false
	}
	native := geometry{r.Left, r.Top, int32(width), int32(height)}
	if g == native {
		return native, true
	}
	if scale < 1 || math.IsNaN(scale) || math.IsInf(scale, 0) ||
		float64(g.Width) != electronPixelExtent(r.Left, r.Right, scale) ||
		float64(g.Height) != electronPixelExtent(r.Top, r.Bottom, scale) {
		return geometry{}, false
	}
	return native, true
}
