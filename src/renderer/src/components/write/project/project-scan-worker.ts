import type { PublishDocument } from './publish-target'
import { scanDocuments } from './publish-checks'

self.onmessage = (event: MessageEvent<PublishDocument[]>) => {
  self.postMessage(scanDocuments(event.data))
}
