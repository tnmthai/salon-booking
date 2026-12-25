import { useState, useEffect } from 'react'
import { useI18n } from '../utils/i18n'
import { SERVICE_TEMPLATES } from '../utils/service-templates'

// Placeholder given to salons created by email-code login.
export const UNNAMED = 'My Salon'
export const WEEK = [1, 2, 3, 4, 5, 6, 0] // Monday first; the server counts from Sunday
export const LOCALES = { en: 'en-NZ', vi: 'vi-VN', mi: 'en-NZ', zh: 'zh-CN', hi: 'hi-IN' }

const TIMES = Array.from({ length: 33 }, (_, i) => {
  const min = 6 * 60 + i * 30
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
})

export const inputClass = 'w-full border border-gray-300 rounded-xl px-3.5 py-3 text-base focus:outline-none focus:ring-2 focus:ring-pink-500/30 focus:border-pink-500'
export const primaryClass = 'w-full bg-pink-600 text-white py-3.5 rounded-xl font-semibold hover:bg-pink-700 disabled:opacity-50'

const makeRow = (name = '', minutes = 30, on = true, category = '') => ({ key: Math.random().toString(36).slice(2), name, minutes, on, category, price: '' })

export function dayName(day, lang) {
  // 4 January 2026 was a Sunday
  return new Date(Date.UTC(2026, 0, 4 + day)).toLocaleDateString(LOCALES[lang] || 'en-NZ', { weekday: 'short', timeZone: 'UTC' })
}

/**
 * Choose services and prices. `onSave` gets the list and may be async; if it
 * throws, the message is shown. `initial` and `onChange` keep a draft.
 */
export function StepServices({ onSave, initial, onChange }) {
  const { t } = useI18n()
  const [type, setType] = useState(initial?.type || '')
  const [rows, setRows] = useState(initial?.rows || [])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => { onChange?.({ type, rows }) }, [type, rows])

  const choose = (key) => {
    const tpl = SERVICE_TEMPLATES[key]
    setType(key)
    setError('')
    setRows(tpl ? tpl.services.map(([name, min, on]) => makeRow(name, min, !!on, tpl.category)) : [makeRow()])
  }
  const change = (key, patch) => setRows(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)))

  const save = async () => {
    const chosen = rows.filter(r => r.on && (r.name.trim() || r.price))
    if (!chosen.length) return setError(t('su_err_none'))
    if (chosen.some(r => r.name.trim().length < 2)) return setError(t('su_err_name'))
    if (chosen.some(r => !(parseFloat(r.price) > 0))) return setError(t('su_err_price'))
    if (chosen.some(r => !(r.minutes >= 5))) return setError(t('su_err_minutes'))
    setSaving(true)
    setError('')
    try {
      await onSave(chosen.map(r => ({ name: r.name.trim(), duration_min: r.minutes, price: parseFloat(r.price), category: r.category })))
    } catch (e) { setError(e.message); setSaving(false) }
  }

  if (!type) {
    return (
      <>
        <h1 className="text-2xl font-bold text-gray-900">{t('su_type_title')}</h1>
        <p className="text-gray-600 mt-1 mb-5">{t('su_type_text')}</p>
        <div className="grid grid-cols-2 gap-3">
          {[...Object.keys(SERVICE_TEMPLATES), 'other'].map(key => (
            <button key={key} onClick={() => choose(key)} className="bg-white border border-gray-200 rounded-xl p-4 text-left hover:border-pink-400">
              <span className="text-2xl block mb-1" aria-hidden="true">{SERVICE_TEMPLATES[key]?.icon || '➕'}</span>
              <span className="font-medium text-gray-900">{t(`su_type_${key}`)}</span>
            </button>
          ))}
        </div>
        <PriceListHelp />
      </>
    )
  }

  return (
    <>
      <h1 className="text-2xl font-bold text-gray-900">{t('su_svc_title')}</h1>
      <p className="text-gray-600 mt-1">{t('su_svc_text')}</p>
      <button onClick={() => setType('')} className="text-sm text-pink-600 font-medium mt-2 mb-4">← {t('su_change_type')}</button>

      <div className="space-y-2">
        {rows.map(r => (
          <div key={r.key} className={`bg-white border rounded-xl p-3 ${r.on ? 'border-pink-300' : 'border-gray-200'}`}>
            <div className="flex items-center gap-3">
              <input type="checkbox" checked={r.on} onChange={e => change(r.key, { on: e.target.checked })} aria-label={r.name || t('su_svc_name')} className="w-5 h-5 shrink-0 accent-pink-600" />
              <input value={r.name} onChange={e => change(r.key, { name: e.target.value })} placeholder={t('su_svc_name')} aria-label={t('su_svc_name')}
                className={`flex-1 min-w-0 bg-transparent text-base focus:outline-none ${r.on ? 'text-gray-900 font-medium' : 'text-gray-500'}`} />
            </div>
            {r.on && (
              <div className="flex gap-3 mt-2 pl-8">
                <label className="flex-1 min-w-0 text-sm text-gray-600">{t('su_price')}
                  <input type="number" inputMode="decimal" min="0" step="0.01" value={r.price} onChange={e => change(r.key, { price: e.target.value })} placeholder="0" className={inputClass} />
                </label>
                <label className="flex-1 min-w-0 text-sm text-gray-600">{t('su_minutes')}
                  <input type="number" inputMode="numeric" min="5" step="5" value={r.minutes || ''} onChange={e => change(r.key, { minutes: parseInt(e.target.value, 10) || 0 })} className={inputClass} />
                </label>
              </div>
            )}
          </div>
        ))}
      </div>
      <button onClick={() => setRows(prev => [...prev, makeRow('', 30, true, SERVICE_TEMPLATES[type]?.category || '')])} className="w-full mt-2 border border-dashed border-gray-300 rounded-xl py-3 text-gray-700 font-medium">+ {t('su_add_own')}</button>

      {error && <p role="alert" className="mt-4 text-red-600 text-sm">{error}</p>}
      <button onClick={save} disabled={saving} className={`${primaryClass} mt-4`}>{saving ? t('su_saving') : t('su_next')}</button>
    </>
  )
}

/** Opening days and hours. Without `info` it only asks for those. */
export function StepHours({ info, onSave, initial, onChange, submitLabel }) {
  const { t, lang } = useI18n()
  const needsName = info?.name === UNNAMED
  const [form, setForm] = useState({
    salon_name: '', staff_name: info?.owner_name || '', address: info?.address || '', phone: info?.phone || '',
    days: [1, 2, 3, 4, 5], start_time: '09:00', end_time: '17:00', ...initial,
  })
  useEffect(() => { onChange?.({ days: form.days, start_time: form.start_time, end_time: form.end_time }) }, [form])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (patch) => setForm(prev => ({ ...prev, ...patch }))
  const toggle = (d) => set({ days: form.days.includes(d) ? form.days.filter(x => x !== d) : [...form.days, d] })

  const save = async () => {
    if (needsName && form.salon_name.trim().length < 2) return setError(t('su_err_salon'))
    if (!form.days.length) return setError(t('su_err_days'))
    if (form.start_time >= form.end_time) return setError(t('su_err_times'))
    setSaving(true)
    setError('')
    try {
      await onSave(form)
    } catch (e) { setError(e.message); setSaving(false) }
  }

  return (
    <>
      <h1 className="text-2xl font-bold text-gray-900">{t('su_hours_title')}</h1>
      <p className="text-gray-600 mt-1 mb-5">{t('su_hours_text')}</p>
      <div className="space-y-5">
        {needsName && (
          <label className="block text-sm font-medium text-gray-700">{t('su_salon_name')}
            <input value={form.salon_name} onChange={e => set({ salon_name: e.target.value })} className={`${inputClass} mt-1 font-normal`} />
          </label>
        )}
        <div>
          <div className="text-sm font-medium text-gray-700 mb-2">{t('su_days')}</div>
          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
            {WEEK.map(d => (
              <button key={d} type="button" onClick={() => toggle(d)} aria-pressed={form.days.includes(d)}
                className={`py-3 rounded-xl text-sm font-medium border ${form.days.includes(d) ? 'bg-pink-600 border-pink-600 text-white' : 'bg-white border-gray-300 text-gray-700'}`}>{dayName(d, lang)}</button>
            ))}
          </div>
        </div>
        <div className="flex gap-3">
          {[['start_time', 'su_open'], ['end_time', 'su_close']].map(([field, label]) => (
            <label key={field} className="flex-1 text-sm font-medium text-gray-700">{t(label)}
              <select value={form[field]} onChange={e => set({ [field]: e.target.value })} className={`${inputClass} mt-1 bg-white font-normal`}>
                {TIMES.map(x => <option key={x}>{x}</option>)}
              </select>
            </label>
          ))}
        </div>
        {info?.staff === 0 && (
          <label className="block text-sm font-medium text-gray-700">{t('su_your_name')}
            <input value={form.staff_name} onChange={e => set({ staff_name: e.target.value })} className={`${inputClass} mt-1 font-normal`} />
            <span className="block text-gray-500 font-normal mt-1">{t('su_your_name_hint')}</span>
          </label>
        )}
        {info && (
          <>
            <label className="block text-sm font-medium text-gray-700">{t('su_address')}
              <input value={form.address} onChange={e => set({ address: e.target.value })} autoComplete="street-address" className={`${inputClass} mt-1 font-normal`} />
            </label>
            <label className="block text-sm font-medium text-gray-700">{t('su_phone')}
              <input type="tel" value={form.phone} onChange={e => set({ phone: e.target.value })} autoComplete="tel" className={`${inputClass} mt-1 font-normal`} />
            </label>
          </>
        )}
      </div>
      {error && <p role="alert" className="mt-4 text-red-600 text-sm">{error}</p>}
      <button onClick={save} disabled={saving} className={`${primaryClass} mt-5`}>{saving ? t('su_saving') : (submitLabel || t('su_finish'))}</button>
    </>
  )
}

/** For owners who would rather not type: we enter the price list for them. */
export function PriceListHelp() {
  const { t } = useI18n()
  return (
    <a href="https://m.me/timia.nz" target="_blank" rel="noreferrer" className="flex items-center gap-3 mt-4 bg-white border border-dashed border-pink-300 rounded-xl p-4 hover:border-pink-500">
      <span className="text-2xl" aria-hidden="true">📷</span>
      <span>
        <span className="block font-medium text-gray-900">{t('su_photo')}</span>
        <span className="block text-sm text-gray-600">{t('su_photo_text')}</span>
      </span>
    </a>
  )
}
