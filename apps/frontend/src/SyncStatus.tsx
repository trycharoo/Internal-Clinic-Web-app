import { useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CheckCircle2, CloudOff, CloudUpload, RefreshCw } from 'lucide-react'
import { Modal } from './chartViews'
import type { ChartSyncView } from './useChartSync'

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

// The short label on the sync button. Conflicts come first: they need the doctor, everything else resolves itself.
export function syncLabel(sync: Pick<ChartSyncView, 'phase' | 'waiting' | 'conflicts' | 'lastSyncedAt'>): string {
  if (sync.conflicts.length) return `${plural(sync.conflicts.length, 'chart needs', 'charts need')} review`
  if (sync.phase === 'syncing') return 'Syncing…'
  if (sync.phase === 'offline') return sync.waiting ? `Offline · ${sync.waiting} waiting` : 'Offline · saved on this device'
  if (sync.phase === 'error') return sync.waiting ? `Sync problem · ${sync.waiting} waiting` : 'Sync problem'
  if (sync.waiting) return `${sync.waiting} waiting to sync`
  return sync.lastSyncedAt ? 'Saved to cloud' : 'Not synced yet'
}

// One sentence on what is true right now, for the sync panel.
export function syncSentence(sync: Pick<ChartSyncView, 'phase' | 'waiting' | 'conflicts'>): string {
  if (sync.phase === 'offline') {
    return sync.waiting
      ? `No connection. ${plural(sync.waiting, 'chart is', 'charts are')} saved on this device and will upload when the connection is back.`
      : 'No connection. Everything is saved on this device; new changes will upload when the connection is back.'
  }
  if (sync.phase === 'error') return `The clinic server had a problem. ${sync.waiting ? `${plural(sync.waiting, 'chart is', 'charts are')} still saved on this device and will be retried.` : 'Nothing is waiting on this device.'}`
  if (sync.waiting) return `${plural(sync.waiting, 'chart has', 'charts have')} changes that have not reached the cloud yet.`
  return 'Every chart change on this device is saved in the cloud.'
}

function time(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function SyncStatus({ sync, onNotify }: { sync: ChartSyncView; onNotify: (text: string, tone?: 'info' | 'error') => void }) {
  const [open, setOpen] = useState(false)
  const label = syncLabel(sync)
  const tone = sync.conflicts.length || sync.phase === 'error' ? 'warning' : sync.phase === 'offline' || sync.waiting ? 'pending' : 'ok'
  const Icon = sync.conflicts.length || sync.phase === 'error' ? AlertTriangle : sync.phase === 'offline' ? CloudOff : sync.phase === 'syncing' ? RefreshCw : sync.waiting ? CloudUpload : CheckCircle2
  return <>
    <button type="button" className={`sync-pill sync-pill-${tone}`} onClick={() => setOpen(true)} aria-label={`Cloud sync: ${label}`}>
      <Icon size={15} aria-hidden="true" /><span>{label}</span>
    </button>
    {/* Rendered at the page root: the sticky top bar would otherwise clip the dialog to its own box. */}
    {open && createPortal(<Modal eyebrow="CLOUD SYNC" title="Charts on this device" icon={<CloudUpload size={19} />} onClose={() => setOpen(false)}
      subtitle="Charts are saved on this device first, so you can keep working without internet. Changes upload to the clinic cloud whenever there is a connection.">
      <div className="modal-form sync-panel">
        <p className="sync-panel-status" role="status">{syncSentence(sync)}</p>
        {sync.errorMessage && <p className="form-error" role="alert">{sync.errorMessage}</p>}
        <p className="sync-panel-meta">{sync.lastSyncedAt ? `Last synced ${time(sync.lastSyncedAt)}` : 'Not synced with the cloud yet on this device.'}</p>

        {sync.conflicts.length > 0 && <section className="sync-panel-section" aria-label="Charts that need review">
          <h3>Changed on another device</h3>
          <p>These charts were edited on another device while this one had its own changes. Choose which version continues. The other version is not merged in: it stays in the cloud history, so copy anything you need from it into the chart.</p>
          <ul>{sync.conflicts.map((conflict) => <li key={conflict.id} className="sync-conflict">
            <strong>{conflict.name}</strong>
            <small>Other device's version {conflict.serverVersion} · noticed {time(conflict.detectedAt)}</small>
            <div className="sync-conflict-actions">
              <button type="button" className="button button-primary" onClick={() => { sync.keepDevice(conflict.id); onNotify(`Keeping this device's version of ${conflict.name}.`) }}>Keep this device's version</button>
              <button type="button" className="button button-secondary" disabled={!conflict.deviceCopyStored} onClick={() => {
                if (sync.takeServer(conflict.id)) onNotify(`${conflict.name} now shows the other device's version. This device's copy stays in the cloud history.`)
                else onNotify('This device’s copy has not reached the cloud yet. Sync first so it is not lost.', 'error')
              }}>Use the other device's version</button>
            </div>
            {!conflict.deviceCopyStored && <small>This device's latest copy uploads at the next sync. Until then only “Keep this device's version” is available.</small>}
          </li>)}</ul>
        </section>}

        {sync.waiting > 0 && <section className="sync-panel-section" aria-label="Charts waiting to upload">
          <h3>Waiting to upload</h3>
          <ul className="sync-waiting">{sync.waitingNames.map((name, index) => <li key={`${name}-${index}`}>{name}</li>)}</ul>
        </section>}

        {sync.skipped > 0 && <p className="sync-panel-meta">{plural(sync.skipped, 'chart', 'charts')} in the cloud could not be read by this app version and {sync.skipped === 1 ? 'was' : 'were'} left untouched.</p>}

        <p className="sync-panel-meta">A change leaves this device's outbox once the cloud confirms it. The charts themselves stay on this device so you can open them offline.</p>
        <div className="modal-actions">
          <button type="button" className="button button-primary" disabled={sync.phase === 'syncing'} onClick={sync.syncNow}><RefreshCw size={16} />Sync now</button>
        </div>
      </div>
    </Modal>, document.body)}
  </>
}
