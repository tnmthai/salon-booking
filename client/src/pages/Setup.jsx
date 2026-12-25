import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../utils/api'
import { useI18n } from '../utils/i18n'
import { StepServices, StepHours, primaryClass } from '../components/SetupSteps'

export function StepDone({ info }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const url = `${window.location.origin}/${info.slug}/book`
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true) } catch { setCopied(false) }
  }
  return (
    <div className="text-center">
      <div className="text-5xl mb-3" aria-hidden="true">🎉</div>
      <h1 className="text-2xl font-bold text-gray-900">{t('su_done_title')}</h1>
      <p className="text-gray-600 mt-1 mb-5">{t('su_done_text')}</p>
      <div className="bg-white border border-gray-200 rounded-xl p-4 mb-3 break-all text-gray-900 font-medium select-all">{url}</div>
      <button onClick={copy} className={primaryClass}>{copied ? `✓ ${t('su_copied')}` : t('su_copy')}</button>
      <a href={url} target="_blank" rel="noreferrer" className="block w-full mt-2 border border-gray-300 bg-white py-3.5 rounded-xl font-medium text-gray-800">{t('su_try')}</a>
      <div className="mt-6 text-sm text-gray-600 space-y-2">
        <p><Link to="/admin/staff" className="text-pink-600 font-medium">{t('su_team')}</Link></p>
        <p><Link to="/admin" className="text-pink-600 font-medium">{t('su_dashboard')}</Link></p>
      </div>
    </div>
  )
}

export default function Setup() {
  const { t } = useI18n()
  const [info, setInfo] = useState(null)
  const [failed, setFailed] = useState(false)

  const load = () => api.getSetup().then(data => { setInfo(data); setFailed(false); window.scrollTo(0, 0) }).catch(() => setFailed(true))
  useEffect(() => { load() }, [])

  if (failed) return <div className="max-w-lg mx-auto px-4 py-12 text-center text-gray-600">{t('su_load_error')} <button onClick={load} className="text-pink-600 font-medium">{t('su_retry')}</button></div>
  if (!info) return <div className="py-12 text-center text-gray-500">...</div>

  // The first thing still missing decides the step, so coming back later works.
  const step = info.services === 0 ? 1 : info.staff_with_hours === 0 ? 2 : 3

  return (
    <div className="max-w-lg mx-auto px-4 py-6 pb-28">
      {step < 3 && (
        <div className="mb-5">
          <div className="text-sm text-gray-500 mb-2">{t('su_step')} {step} / 2</div>
          <div className="flex gap-2">{[1, 2].map(n => <div key={n} className={`h-1.5 flex-1 rounded-full ${n <= step ? 'bg-pink-600' : 'bg-gray-200'}`} />)}</div>
        </div>
      )}
      {step === 1 && <StepServices onSave={async (list) => { await api.setupServices(list); await load() }} />}
      {step === 2 && <StepHours info={info} onSave={async (form) => { await api.setupHours(form); await load() }} />}
      {step === 3 && <StepDone info={info} />}
    </div>
  )
}
