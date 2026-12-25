import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { api, setToken } from '../utils/api'
import { useI18n } from '../utils/i18n'
import { PASSWORD_RULES, nameLooksLikeLink } from '../utils/validation'
import { StepServices, StepHours, WEEK, dayName, inputClass, primaryClass } from '../components/SetupSteps'

const LANGS = [['en', 'EN'], ['vi', 'VI'], ['mi', 'MI'], ['zh', '中文'], ['hi', 'हिन्दी']]
const DRAFT = 'timia_start'
const RESEND_SECONDS = 60

// The draft survives a reload, because phones often drop the page while the
// owner is in their email app looking for the code. Never holds a password.
function readDraft() {
  try { return JSON.parse(sessionStorage.getItem(DRAFT)) || {} } catch { return {} }
}
function writeDraft(draft) {
  try { sessionStorage.setItem(DRAFT, JSON.stringify(draft)) } catch { /* private mode: works without */ }
}

function Preview({ draft, onEdit }) {
  const { t, lang } = useI18n()
  const { days, start_time, end_time } = draft.hours
  return (
    <div className="bg-white border border-gray-200 rounded-2xl p-4 mb-6">
      <ul className="divide-y divide-gray-100">
        {draft.services.map((s, i) => (
          <li key={i} className="flex justify-between gap-3 py-2">
            <span className="min-w-0"><span className="block text-gray-900">{s.name}</span><span className="text-sm text-gray-500">{s.duration_min} min</span></span>
            <span className="font-semibold text-pink-600">${s.price}</span>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => onEdit('services')} className="text-sm text-pink-600 font-medium">{t('st_edit')}</button>
      <div className="border-t border-gray-100 mt-3 pt-3 text-gray-700">
        {WEEK.filter(d => days.includes(d)).map(d => dayName(d, lang)).join(', ')}, {start_time} - {end_time}
        <button type="button" onClick={() => onEdit('hours')} className="block text-sm text-pink-600 font-medium mt-1">{t('st_edit')}</button>
      </div>
    </div>
  )
}

/** Set up a salon first, create the account last. Reached from "Start free". */
export default function Start() {
  const { t, lang, switchLang } = useI18n()
  const [draft, setDraft] = useState(() => ({ step: 'services', account: { salon_name: '', owner_name: '', email: '', phone: '' }, ...readDraft() }))
  const [agreed, setAgreed] = useState(draft.step === 'code')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [byPassword, setByPassword] = useState(false)
  const [wait, setWait] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [emailTaken, setEmailTaken] = useState(false)

  useEffect(() => { writeDraft(draft) }, [draft])
  useEffect(() => { window.scrollTo(0, 0); setError('') }, [draft.step])
  useEffect(() => {
    if (wait <= 0) return
    const timer = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(timer)
  }, [wait])
  useEffect(() => {
    const ref = new URLSearchParams(window.location.search).get('ref')
    if (ref) setDraft(d => ({ ...d, ref }))
  }, [])

  const patch = (p) => setDraft(d => ({ ...d, ...p }))
  const account = draft.account
  const setAccount = (p) => { setEmailTaken(false); setDraft(d => ({ ...d, account: { ...d.account, ...p } })) }
  // After editing from the preview, go straight back to it.
  const nextAfterServices = draft.hours && draft.reviewing ? 'account' : 'hours'

  const showError = (err) => {
    if (err.code === 'email_taken') { setEmailTaken(true); setError(t('register_error_email_taken')) }
    else if (err.code === 'bad_code') setError(t('st_bad_code'))
    else setError(err.status && err.status < 500 ? err.message : t('st_err_failed'))
  }

  const sendCode = async () => {
    setBusy(true)
    setError('')
    try {
      await api.sendCode({ email: account.email.trim() })
      setCode('')
      setWait(RESEND_SECONDS)
      patch({ step: 'code' })
    } catch (err) {
      // Our email is down. Do not lose the signup over it.
      if (err.code === 'not_sent') setByPassword(true)
      showError(err)
    }
    setBusy(false)
  }

  const create = async (secret) => {
    setBusy(true)
    setError('')
    try {
      const data = await api.start({
        ...account, email: account.email.trim(), ...secret,
        services: draft.services, ...draft.hours, referral_code: draft.ref || '', lang,
      })
      try { sessionStorage.removeItem(DRAFT) } catch { /* nothing stored */ }
      setToken(data.token)
      // Full load, so the admin area starts with the new account.
      window.location.assign('/admin/setup')
    } catch (err) {
      showError(err)
      setBusy(false)
    }
  }

  const submitAccount = (e) => {
    e.preventDefault()
    let problem = ''
    if (account.salon_name.trim().length < 2) problem = t('register_error_salon_name')
    else if (nameLooksLikeLink(account.salon_name)) problem = t('register_error_name_is_link')
    else if (account.owner_name.trim().length < 2) problem = t('register_error_owner_name')
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email.trim())) problem = t('register_error_email')
    else if (account.phone && account.phone.replace(/\D/g, '').length < 7) problem = t('register_error_phone')
    else if (byPassword && !PASSWORD_RULES.every(([, ok]) => ok(password))) problem = t('register_error_password')
    else if (!agreed) problem = t('register_error_terms')
    if (problem) return setError(problem)
    if (byPassword) create({ password })
    else sendCode()
  }

  const typeCode = (value) => {
    const digits = value.replace(/\D/g, '').slice(0, 6)
    setCode(digits)
    if (digits.length === 6 && !busy) create({ code: digits })
  }

  const stepNumber = { services: 1, hours: 2, account: 3, code: 3 }[draft.step]
  const back = { hours: 'services', account: 'hours', code: 'account' }[draft.step]
  const label = 'block text-sm font-medium text-gray-700'

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-white border-b border-gray-200">
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between">
          <Link to="/" className="text-lg font-bold text-pink-600 flex items-center gap-2"><img src="/logo.png" alt="" className="w-8 h-8 rounded-full" /> Timia</Link>
          <div className="flex items-center gap-3">
            <Link to="/login" className="text-sm text-gray-600">{t('register_sign_in')}</Link>
            <select value={lang} onChange={e => switchLang(e.target.value)} aria-label="Language" className="text-sm border rounded-lg px-2 py-1.5">
              {LANGS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="max-w-lg mx-auto px-4 py-6 pb-28">
        <div className="mb-5">
          <div className="flex justify-between text-sm text-gray-500 mb-2">
            <span>{t('su_step')} {stepNumber} / 3</span>
            {back && <button onClick={() => patch({ step: back })} className="text-gray-600">{t('prev')}</button>}
          </div>
          <div className="flex gap-2">{[1, 2, 3].map(n => <div key={n} className={`h-1.5 flex-1 rounded-full ${n <= stepNumber ? 'bg-pink-600' : 'bg-gray-200'}`} />)}</div>
        </div>

        {draft.step === 'services' && (
          <StepServices initial={draft.picker} onChange={picker => patch({ picker })}
            onSave={services => patch({ services, step: nextAfterServices })} />
        )}
        {draft.step === 'hours' && (
          <StepHours initial={draft.hours} submitLabel={t('su_next')}
            onSave={({ days, start_time, end_time }) => patch({ hours: { days, start_time, end_time }, step: 'account', reviewing: true })} />
        )}

        {draft.step === 'account' && (
          <form onSubmit={submitAccount} noValidate>
            <h1 className="text-2xl font-bold text-gray-900">{t('st_preview_title')}</h1>
            <p className="text-gray-600 mt-1 mb-4">{t('st_preview_text')}</p>
            <Preview draft={draft} onEdit={step => patch({ step })} />
            <div className="space-y-4">
              <label className={label}>{t('st_salon')}
                <input value={account.salon_name} onChange={e => setAccount({ salon_name: e.target.value })} placeholder={t('register_business_placeholder')} autoComplete="organization" className={`${inputClass} mt-1 bg-white font-normal`} />
              </label>
              <label className={label}>{t('su_your_name')}
                <input value={account.owner_name} onChange={e => setAccount({ owner_name: e.target.value })} autoComplete="name" className={`${inputClass} mt-1 bg-white font-normal`} />
              </label>
              <label className={label}>{t('st_email')}
                <input type="email" value={account.email} onChange={e => setAccount({ email: e.target.value })} placeholder="you@example.com" autoComplete="email" className={`${inputClass} mt-1 bg-white font-normal`} />
              </label>
              <label className={label}>{t('su_phone')}
                <input type="tel" value={account.phone} onChange={e => setAccount({ phone: e.target.value })} placeholder="021 123 4567" autoComplete="tel" className={`${inputClass} mt-1 bg-white font-normal`} />
              </label>
              {byPassword && (
                <div>
                  <label className={label}>{t('register_password')}
                    <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" className={`${inputClass} mt-1 bg-white font-normal`} />
                  </label>
                  <ul className="text-sm mt-1.5 space-y-0.5">
                    {PASSWORD_RULES.map(([key, ok]) => <li key={key} className={ok(password) ? 'text-green-700' : 'text-gray-500'}>{ok(password) ? '✓' : '•'} {t(key)}</li>)}
                  </ul>
                </div>
              )}
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} className="w-5 h-5 shrink-0 accent-pink-600" />
                <span className="text-sm text-gray-600">{t('register_agree')} <Link to="/terms" target="_blank" className="text-pink-600">{t('register_terms')}</Link></span>
              </label>
            </div>
            {error && <div role="alert" className="mt-4 bg-red-50 text-red-700 p-3 rounded-xl text-sm">{error} {emailTaken && <Link to="/login" className="font-semibold underline">{t('register_sign_in')}</Link>}</div>}
            <button type="submit" disabled={busy} className={`${primaryClass} mt-4`}>{busy ? t('su_saving') : t('st_send_code')}</button>
            {!byPassword && <p className="text-sm text-gray-500 text-center mt-2">{t('st_no_password')}</p>}
            {byPassword && <button type="button" onClick={() => { setByPassword(false); setError('') }} className="block mx-auto mt-3 text-sm text-pink-600 font-medium">{t('st_use_code')}</button>}
          </form>
        )}

        {draft.step === 'code' && (
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{t('st_code_title')}</h1>
            <p className="text-gray-600 mt-1 mb-5">{t('st_code_text')} <strong className="text-gray-900 break-all">{account.email}</strong></p>
            <label className={label}>{t('st_code_label')}
              <input value={code} onChange={e => typeCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus
                className={`${inputClass} mt-1 bg-white text-center text-2xl tracking-[0.4em] font-semibold`} />
            </label>
            {error && <div role="alert" className="mt-4 bg-red-50 text-red-700 p-3 rounded-xl text-sm">{error} {emailTaken && <Link to="/login" className="font-semibold underline">{t('register_sign_in')}</Link>}</div>}
            <button onClick={() => create({ code })} disabled={busy || code.length !== 6} className={`${primaryClass} mt-4`}>{busy ? t('su_saving') : t('st_confirm')}</button>
            <p className="text-sm text-gray-500 mt-4 text-center">{t('st_code_spam')}</p>
            <div className="mt-3 flex flex-col items-center gap-3 text-sm font-medium text-pink-600">
              {wait > 0 ? <span className="text-gray-500 font-normal">{t('st_resend_in')} {wait}s</span>
                : <button onClick={sendCode} disabled={busy}>{t('st_resend')}</button>}
              <button onClick={() => patch({ step: 'account' })}>{t('st_change_email')}</button>
              <button onClick={() => { setByPassword(true); patch({ step: 'account' }) }}>{t('st_use_password')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
