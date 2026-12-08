import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { isServerFailure, userMessage, type ApiError } from './api'

export function Field({ label, children, required, hint }: { label: string; children: ReactNode; required?: boolean; hint?: string }) {
  return <label className="form-field"><span className="field-label">{label}{required && <i> *</i>}{hint && <small>{hint}</small>}</span>{children}</label>
}

// Shown in place of a view's server data when the clinic server cannot be reached or fails. The data is not shown
// at all in that state, so an earlier response can never pass for the current one.
export function ServerErrorBanner({ error, what, onRetry }: { error: ApiError; what: string; onRetry: () => void }) {
  const serverProblem = isServerFailure(error)
  return <div className="server-error-banner" role="alert">
    <span className="server-error-icon"><AlertTriangle size={18} /></span>
    <div>
      <strong>{serverProblem ? `${what} can’t be loaded` : `${what} couldn’t be updated`}</strong>
      <p>{userMessage(error)}</p>
    </div>
    <button type="button" className="button button-secondary" onClick={onRetry}>Try again</button>
  </div>
}

export function ServerLoading({ what }: { what: string }) {
  return <p className="server-loading" role="status">Loading {what}…</p>
}
