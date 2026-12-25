import { useState, useEffect } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useI18n } from '../utils/i18n'

const LOCALES = { en: 'en-NZ', vi: 'vi-VN', mi: 'en-NZ', zh: 'zh-CN', hi: 'hi-IN' }
const LANGS = [['en', 'EN'], ['vi', 'VI'], ['mi', 'MI'], ['zh', '中文'], ['hi', 'हिन्दी']]

// What to show once there is nothing left to answer.
const RESULTS = {
  accepted: { icon: '✅', title: 'rr_accepted', text: 'rr_accepted_text', showNew: true },
  declined: { icon: '👍', title: 'rr_declined', text: 'rr_declined_text' },
  withdrawn: { icon: 'ℹ️', title: 'rr_closed', text: 'rr_closed_text' },
  expired: { icon: '⌛', title: 'rr_expired', text: 'rr_contact_text' },
  taken: { icon: '⚠️', title: 'rr_taken', text: 'rr_contact_text' },
}

/** Opened from the "new time" email. Nothing changes until a button is pressed. */
export default function RescheduleReply() {
  const { token } = useParams()
  const { t, lang, switchLang } = useI18n()
  const [info, setInfo] = useState(null)
  const [state, setState] = useState('loading')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch(`/api/reschedule/${token}`)
      .then(async res => {
        if (res.status === 404) return setState('notfound')
        if (!res.ok) throw new Error()
        const data = await res.json()
        setInfo(data)
        setState(data.state)
      })
      .catch(() => setState('failed'))
  }, [token])

  const answer = async (choice) => {
    setSending(true)
    setError('')
    try {
      const res = await fetch(`/api/reschedule/${token}/${choice}`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!data.state) throw new Error()
      setState(data.state)
    } catch {
      setError(t('rr_error'))
    }
    setSending(false)
  }

  const when = (value) => {
    const d = new Date(value)
    const opts = { timeZone: info.timezone }
    const locale = LOCALES[lang] || 'en-NZ'
    return {
      date: d.toLocaleDateString(locale, { ...opts, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      time: d.toLocaleTimeString(locale, { ...opts, hour: '2-digit', minute: '2-digit' }),
    }
  }

  const result = RESULTS[state]

  return (
    <div className="min-h-screen bg-gradient-to-br from-pink-50 via-purple-50 to-indigo-50">
      <div className="bg-white/80 shadow-sm">
        <div className="max-w-md mx-auto px-4 py-4 flex items-center justify-between">
          <Link to="/" className="text-xl font-bold text-pink-600 flex items-center gap-2"><img src="/logo.png" alt="" className="w-8 h-8 rounded-full" /> Timia</Link>
          <select value={lang} onChange={e => switchLang(e.target.value)} aria-label="Language" className="text-sm border rounded-lg px-2 py-1.5">
            {LANGS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
        </div>
      </div>

      <div className="max-w-md mx-auto px-4 py-10">
        <div className="bg-white rounded-2xl shadow-lg p-6">
          {state === 'loading' && <p className="text-center text-gray-500 py-8">...</p>}
          {state === 'notfound' && <p className="text-center text-gray-600 py-8">{t('rr_notfound')}</p>}
          {state === 'failed' && <p className="text-center text-gray-600 py-8">{t('rr_error')}</p>}

          {info && state === 'pending' && (
            <>
              <h1 className="text-2xl font-bold text-gray-900 text-center">{t('rr_title')}</h1>
              <p className="text-gray-600 text-center mt-2"><strong>{info.salon_name}</strong> {t('rr_intro')}</p>
              <p className="text-sm text-gray-500 text-center mt-1">{info.service_name} · {info.staff_name}</p>

              <div className="mt-6 rounded-xl bg-gray-50 p-4">
                <div className="text-sm text-gray-500">{t('rr_current')}</div>
                <div className="text-gray-700">{when(info.old_start_time).date}, {when(info.old_start_time).time}</div>
              </div>
              <div className="mt-3 rounded-xl bg-green-50 border-2 border-green-300 p-4">
                <div className="text-sm text-gray-600">{t('rr_new')}</div>
                <div className="text-lg font-bold text-green-700">{when(info.new_start_time).date}</div>
                <div className="text-lg font-bold text-green-700">{when(info.new_start_time).time}</div>
              </div>

              {error && <p role="alert" className="mt-4 text-sm text-red-600 text-center">{error}</p>}
              <button onClick={() => answer('accept')} disabled={sending}
                className="mt-6 w-full bg-pink-600 text-white py-3 rounded-xl font-semibold hover:bg-pink-700 disabled:opacity-50">{t('rr_accept')}</button>
              <button onClick={() => answer('decline')} disabled={sending}
                className="mt-2 w-full border py-3 rounded-xl font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">{t('rr_decline')}</button>
            </>
          )}

          {info && result && (
            <div className="text-center" role="status">
              <div className="text-4xl mb-3">{result.icon}</div>
              <h1 className="text-xl font-bold text-gray-900">{t(result.title)}</h1>
              {result.showNew && <p className="mt-3 text-lg font-semibold text-green-700">{when(info.new_start_time).date}, {when(info.new_start_time).time}</p>}
              <p className="text-gray-600 mt-3">{t(result.text)}</p>
              {info.salon_phone && <a href={`tel:${info.salon_phone.replace(/[^\d+]/g, '')}`} className="inline-block mt-4 text-pink-600 font-medium">📞 {info.salon_name}: {info.salon_phone}</a>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
