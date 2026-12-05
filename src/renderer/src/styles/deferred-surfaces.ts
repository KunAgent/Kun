// Surface sheets that no first screen needs: Settings, Write, Workflow, the
// graph/canvas workbenches and the usage panel. main.tsx imports this module
// after the first frame instead of pulling each sheet into the startup chunk,
// where their parse used to delay first paint. Import order preserves the old
// entry order, so later overrides still win.
import '@xyflow/react/dist/style.css'
import './deferred-surfaces.css'
