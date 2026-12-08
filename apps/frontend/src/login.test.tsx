import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { storageKeys } from './test/fixtures'
import { createUser, demoAccounts, openChart, renderDemo, savedPatients, savedQueue, seedBaseStorage, seedQueue, signIntoDemo } from './test/helpers'
import { testClinic } from './test/testClinic'

beforeEach(() => {
  seedBaseStorage()
})

describe('demo controls and session preservation', () => {
  it('returns from the synthetic workspace to sign-in without granting a selected role access', async () => {
    const user = createUser()
    renderDemo()
    await user.click(screen.getByRole('button', { name: 'Log in as' }))
    expect(screen.getByRole('button', { name: 'Explore demo workspace' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Patient' }))
    expect(screen.getByRole('heading', { name: 'Your care starts here.' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Search patients' })).not.toBeInTheDocument()
    expect(savedPatients()).toHaveLength(2)
  })

  it('preserves unsaved visit and prescription drafts when viewing sign-in and returning to the demo', async () => {
    const user = createUser()
    renderDemo()
    await openChart(user)

    await user.click(screen.getAllByRole('button', { name: 'Start visit' })[0])
    await user.type(screen.getByPlaceholderText('e.g. Blood pressure, temperature, exam findings'), 'Synthetic observed signs')
    await user.type(screen.getByPlaceholderText('Add a working diagnosis'), 'Synthetic assessment draft')

    await user.click(screen.getByRole('button', { name: /^Prescriptions\s*\d+/ }))
    await user.type(screen.getByRole('textbox', { name: /Medication name/ }), 'Synthetic draft medication')

    await user.click(screen.getByRole('button', { name: 'Log in as' }))
    expect(screen.queryByRole('textbox', { name: 'Search patients' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Explore demo workspace' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Alice Santos' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /Medication name/ })).toHaveValue('Synthetic draft medication')

    await user.click(screen.getByRole('button', { name: /^Visit notes/ }))
    expect(screen.getByPlaceholderText('e.g. Blood pressure, temperature, exam findings')).toHaveValue('Synthetic observed signs')
    expect(screen.getByPlaceholderText('Add a working diagnosis')).toHaveValue('Synthetic assessment draft')
    expect(savedPatients()[0].records).toEqual([])
    expect(savedPatients()[0].prescriptions).toEqual([])
  })

  it('resets this browser’s synthetic charts to the starting set, downloads the charts saved in the cloud again, and leaves bookings and today’s queue on the clinic server', async () => {
    testClinic.handle('PUT', '/api/booking-days', JSON.stringify({ dates: ['2026-11-10'] }))
    seedQueue({ entries: [{ id: 'q-old', number: 'R-001', name: 'Test', phone: '0917', joinedAt: new Date().toISOString(), status: 'waiting' }] })
    const user = createUser()
    renderDemo()
    // The charts already in this browser upload first; a reset is refused until they have.
    await screen.findByRole('button', { name: 'Cloud sync: Saved to cloud' })
    expect(testClinic.state.charts.map((chart) => chart.id).sort()).toEqual(['patient-a', 'patient-b'])
    await user.click(screen.getByRole('button', { name: 'Reset demo' }))
    expect(await screen.findByRole('heading', { name: /Good morning, Maya/ })).toBeInTheDocument()
    // The five sample charts, plus the two charts the cloud holds, which download again.
    await waitFor(() => expect(savedPatients().map((patient) => patient.id).sort()).toEqual(['p-1001', 'p-1002', 'p-1003', 'p-1004', 'p-1005', 'patient-a', 'patient-b']))
    expect(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Patients/ })).toHaveTextContent('7')
    for (const name of ['Paolo Mendoza', 'Alice Santos']) {
      fireEvent.change(screen.getByRole('textbox', { name: 'Search patients' }), { target: { value: name } })
      expect(within(screen.getByRole('textbox', { name: 'Search patients' }).parentElement!).getByRole('button', { name: new RegExp(name) })).toBeInTheDocument()
    }
    // The untouched sample charts are a local starting set: nothing new is uploaded.
    expect(testClinic.state.charts).toHaveLength(2)
    // The clinic server keeps its shared data: a reset in one browser must not erase another device’s queue or bookings.
    expect(savedQueue().entries).toHaveLength(1)
    expect(testClinic.state.bookingDays).toEqual(['2026-11-10'])
  })
})

describe('role-specific sign-in forms and routes', () => {
  it.each(['/login', '/', '/demo/doctor', '/demo/attendant', '/demo/patient'])('normalizes fresh %s access to /login without exposing workspaces', (path) => {
    window.history.replaceState({}, '', path)
    render(<App />)
    expect(window.location.pathname).toBe('/login')
    expect(screen.getByRole('heading', { name: 'Welcome back, doctor.' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Doctor' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Email address', { exact: true })).toHaveAttribute('autocomplete', 'username')
    expect(screen.getByLabelText('Password', { exact: true })).toHaveAttribute('type', 'password')
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Reception workspace' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Welcome, Sofia.' })).not.toBeInTheDocument()
  })

  it('validates fields, toggles password visibility, shows help, and clears state on role switch', async () => {
    const user = createUser()
    render(<App />)
    const email = screen.getByLabelText('Email address', { exact: true })
    const password = screen.getByLabelText('Password', { exact: true })
    const submit = screen.getByRole('button', { name: 'Sign in as Doctor' })

    await user.click(submit)
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(password).toHaveAttribute('aria-invalid', 'true')

    await user.type(email, 'invalid-address')
    await user.type(password, '   ')
    await user.click(submit)
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(password).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(password).toHaveAttribute('type', 'text')
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(password).toHaveAttribute('type', 'password')

    await user.click(screen.getByRole('button', { name: 'Forgot password?' }))
    expect(screen.getByRole('status')).toHaveTextContent(/not|unavailable|connect/i)

    await user.click(screen.getByRole('button', { name: 'Show password' }))
    await user.click(screen.getByRole('button', { name: 'Patient' }))
    expect(email).toHaveValue('')
    expect(password).toHaveValue('')
    expect(password).toHaveAttribute('type', 'password')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Sign in as Patient' }))
    expect(email).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Attendant / Secretary' }))
    expect(email).not.toHaveAttribute('aria-invalid', 'true')
    expect(password).not.toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Need access?' }))
    expect(screen.getByRole('status')).toHaveTextContent(/clinic|administrator/i)
  })

  it('rejects unknown credentials and role mismatches without leaving login or persisting credentials', async () => {
    const user = createUser()
    render(<App />)
    const records = localStorage.getItem(storageKeys.patients)

    await user.click(screen.getByRole('button', { name: 'Patient' }))
    await user.type(screen.getByLabelText('Email address', { exact: true }), demoAccounts.Doctor.email)
    await user.type(screen.getByLabelText('Password', { exact: true }), demoAccounts.Doctor.password)
    await user.click(screen.getByRole('button', { name: 'Sign in as Patient' }))

    expect(screen.getByRole('alert')).toHaveTextContent('These demo credentials do not match the selected role.')
    expect(window.location.pathname).toBe('/login')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(screen.getByLabelText('Email address')).toHaveValue(demoAccounts.Doctor.email)

    await user.clear(screen.getByLabelText('Email address'))
    await user.type(screen.getByLabelText('Email address'), '  synthetic@example.test  ')
    await user.type(screen.getByLabelText('Password'), 'Synthetic-only-password')
    await user.click(screen.getByRole('button', { name: 'Sign in as Patient' }))

    expect(screen.getByRole('alert')).toHaveTextContent('These demo credentials do not match the selected role.')
    expect(localStorage.getItem(storageKeys.patients)).toBe(records)
    expect(Object.values(localStorage).join(' ')).not.toContain('Synthetic-only-password')
    expect(Object.values(localStorage).join(' ')).not.toContain('synthetic@example.test')
    expect(sessionStorage.length).toBe(0)
  })

  it.each(['Doctor', 'Attendant', 'Patient'] as const)('signs into %s via demo credentials, hides them from storage, and clears session on Log in as', async (role) => {
    const user = createUser()
    render(<App />)
    const records = localStorage.getItem(storageKeys.patients)

    await user.click(screen.getByRole('button', { name: role === 'Attendant' ? 'Attendant / Secretary' : role }))
    await user.click(screen.getByText('Demo credentials', { exact: true }))
    expect(screen.getByText(demoAccounts[role].email, { exact: true })).toBeVisible()
    expect(screen.getByText(demoAccounts[role].password, { exact: true })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Use demo credentials' }))
    expect(window.location.pathname).toBe('/login')

    await user.click(screen.getByRole('button', { name: `Sign in as ${role}` }))
    expect(window.location.pathname).toBe(demoAccounts[role].path)
    expect(screen.getByRole('heading', { name: demoAccounts[role].heading })).toBeInTheDocument()
    expect(localStorage.getItem(storageKeys.patients)).toBe(records)

    const persisted = Object.values(localStorage).join(' ')
    for (const account of Object.values(demoAccounts)) {
      expect(persisted).not.toContain(account.email)
      expect(persisted).not.toContain(account.password)
    }
    expect(sessionStorage.length).toBe(0)

    await user.click(screen.getByRole('button', { name: 'Log in as' }))
    expect(window.location.pathname).toBe('/login')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    window.history.pushState({}, '', demoAccounts[role].path)
    fireEvent.popState(window)
    expect(window.location.pathname).toBe('/login')
    expect(screen.queryByRole('heading', { name: demoAccounts[role].heading })).not.toBeInTheDocument()
  })

  it('keeps a same-role history route, clears session on cross-role history tampering, and resets on remount', async () => {
    const user = createUser()
    const view = render(<App />)
    await signIntoDemo(user, 'Patient')

    window.history.pushState({}, '', '/demo/patient')
    fireEvent.popState(window)
    expect(window.location.pathname).toBe('/demo/patient')
    expect(screen.getByRole('heading', { name: 'Welcome, Sofia.' })).toBeInTheDocument()

    window.history.pushState({}, '', '/demo/doctor')
    fireEvent.popState(window)
    expect(window.location.pathname).toBe('/login')
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument()

    window.history.pushState({}, '', '/demo/patient')
    fireEvent.popState(window)
    expect(window.location.pathname).toBe('/login')
    expect(screen.queryByRole('heading', { name: 'Welcome, Sofia.' })).not.toBeInTheDocument()

    await signIntoDemo(user, 'Doctor')
    const records = localStorage.getItem(storageKeys.patients)
    view.unmount()

    render(<App />)
    expect(window.location.pathname).toBe('/login')
    expect(screen.getByLabelText('Email address')).toHaveValue('')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(localStorage.getItem(storageKeys.patients)).toBe(records)
  })

  it('enforces role UI boundaries for Patient and Attendant and keeps public check-in isolated', async () => {
    const today = new Date()
    const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    seedQueue({ date, token: 'test-daily-token', entries: [] })

    const user = createUser()
    const view = render(<App />)
    await signIntoDemo(user, 'Patient')
    expect(screen.queryByText('Alice Santos')).not.toBeInTheDocument()
    expect(screen.queryByText('Bea Cruz')).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Search patients' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /New walk-in|Book appointment|Record triage|Prescriptions|Clinical notes/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Open patient check-in' }))
    expect(await screen.findByRole('heading', { name: 'Join today’s queue' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))
    expect(window.location.pathname).toBe('/demo/patient')
    expect(screen.getByRole('heading', { name: 'Welcome, Sofia.' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Log in as' }))
    await signIntoDemo(user, 'Attendant')
    expect(screen.getByRole('button', { name: 'New walk-in' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Book appointment' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Clinical notes|Prescriptions|Start consultation|Generate today’s QR|View history/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Search patients' })).not.toBeInTheDocument()
    view.unmount()

    window.history.replaceState({}, '', '/?queue=test-daily-token')
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Join today’s queue' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Password', { exact: true })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))
    expect(screen.getByRole('heading', { name: 'Welcome back, doctor.' })).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })
})

describe('sign-in hero slideshow', () => {
  function stubMotion({ reduced = false, narrow = true }: { reduced?: boolean; narrow?: boolean } = {}) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduced : narrow,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
  }

  function slides() {
    return Array.from(document.querySelectorAll<HTMLImageElement>('.login-hero-slide'))
  }

  function activeSlide() {
    return slides().findIndex((slide) => slide.classList.contains('is-active'))
  }

  it('starts on the main clinic image, offers no cover upload, and rotates every 6 seconds without pausing on hover', () => {
    stubMotion()
    vi.useFakeTimers()
    render(<App />)

    expect(slides()).toHaveLength(4)
    expect(slides()[0]).toHaveAttribute('src', '/images/clinic-hero.jpg')
    expect(slides()[1]).toHaveAttribute('src', '/images/clinic-consultation-tablet.jpg')
    expect(slides()[2]).toHaveAttribute('src', '/images/clinic-consultation-desk.jpg')
    expect(slides()[3]).toHaveAttribute('src', '/images/clinic-consultation-interview.jpg')
    expect(activeSlide()).toBe(0)
    expect(screen.queryByRole('button', { name: 'Change cover' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reset cover' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Choose a cover image')).not.toBeInTheDocument()

    act(() => { vi.advanceTimersByTime(6000) })
    expect(activeSlide()).toBe(1)
    expect(screen.getByRole('button', { name: 'Show hero image 2' })).toHaveAttribute('aria-current', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Show hero image 4' }))
    expect(activeSlide()).toBe(3)
    // Selecting a dot restarts that slide's 6 seconds; rotation then keeps sliding (no pause).
    act(() => { vi.advanceTimersByTime(5999) })
    expect(activeSlide()).toBe(3)
    act(() => { vi.advanceTimersByTime(1) })
    expect(activeSlide()).toBe(0)
  })

  it('does not rotate when the user prefers reduced motion', () => {
    stubMotion({ reduced: true })
    vi.useFakeTimers()
    render(<App />)

    expect(activeSlide()).toBe(0)
    act(() => { vi.advanceTimersByTime(18000) })
    expect(activeSlide()).toBe(0)
  })

  it('rotates on wide screens too, starting from the main clinic image', () => {
    stubMotion({ narrow: false })
    vi.useFakeTimers()
    render(<App />)

    expect(slides()[0]).toHaveClass('login-hero-main')
    expect(activeSlide()).toBe(0)
    act(() => { vi.advanceTimersByTime(6000) })
    expect(activeSlide()).toBe(1)
  })
})
