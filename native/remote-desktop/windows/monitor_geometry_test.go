package main

import "testing"

func TestBindScaledMonitor(t *testing.T) {
	for _, tc := range []struct {
		name      string
		requested geometry
		monitor   rectangle
		scale     float64
		want      geometry
	}{
		{"QHD at 150 percent", geometry{0, 0, 2561, 1440}, rectangle{0, 0, 2560, 1440}, 1.5, geometry{0, 0, 2560, 1440}},
		{"left of primary", geometry{-2560, 0, 2561, 1440}, rectangle{-2560, 0, 0, 1440}, 1.5, geometry{-2560, 0, 2560, 1440}},
		{"exact legacy bounds", geometry{0, 0, 1920, 1080}, rectangle{0, 0, 1920, 1080}, 0, geometry{0, 0, 1920, 1080}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := tc.requested.bindMonitor(tc.monitor, tc.scale)
			if !ok || got != tc.want {
				t.Fatalf("got %v, matched %v, want %v", got, ok, tc.want)
			}
		})
	}
}

func TestRejectDifferentMonitorOrUnrelatedGeometry(t *testing.T) {
	requested := geometry{0, 0, 2561, 1440}
	for _, r := range []rectangle{{1, 0, 2561, 1440}, {0, 0, 1920, 1080}, {0, 0, 2560, 1435}, {0, 0, 0, 0}} {
		if _, ok := requested.bindMonitor(r, 1.5); ok {
			t.Errorf("unexpected match for %v", r)
		}
	}
	if _, ok := requested.bindMonitor(rectangle{0, 0, 2560, 1440}, 0); ok {
		t.Error("legacy configuration must match exact pixels")
	}
}
