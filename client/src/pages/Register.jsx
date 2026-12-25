import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, setToken } from '../utils/api'
import { sanitizeSlug } from '../utils/validation'
import { useI18n } from '../utils/i18n'

// Same rules as server/utils/validation.js. Shown under the field, because the
// server used to be the only place that mentioned the special character.
const PASSWORD_RULES = [
  ['register_pw_length', (v) => v.length >= 8],
  ['register_pw_special', (v) => /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?~`]/.test(v)],
]

export default function Register() {
  const { t, lang } = useI18n()
  const [form, setForm] = useState({ salon_name: '', slug: '', email: '', password: '', owner_name: '', phone: '' })
  const [editLink, setEditLink] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const generateSlug = (name) => {
    return name.toLowerCase()
      .replace(/[àáạảãâầấậẩẫăằắặẳẵ]/g, 'a')
      .replace(/[èéẹẻẽêềếệểễ]/g, 'e')
      .replace(/[ìíịỉĩ]/g, 'i')
      .replace(/[òóọỏõôồốộổỗơờớợởỡ]/g, 'o')
      .replace(/[ùúụủũưừứựửữ]/g, 'u')
      .replace(/[ỳýỵỷỹ]/g, 'y')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  }

  const checkForm = () => {
    if (form.salon_name.trim().length < 2) return t('register_error_salon_name')
    // People pasted their Instagram link here and got it as their booking link.
    if (/^(https?:|www\.)|\.(com|nz|net|org)\b/i.test(form.salon_name.trim())) return t('register_error_name_is_link')
    if (form.owner_name.trim().length < 2) return t('register_error_owner_name')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return t('register_error_email')
    if (!PASSWORD_RULES.every(([, ok]) => ok(form.password))) return t('register_error_password')
    if (form.phone && form.phone.replace(/\D/g, '').length < 7) return t('register_error_phone')
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(form.slug)) { setEditLink(true); return t('register_error_link') }
    if (!agreed) return t('register_error_terms')
    return ''
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    const problem = checkForm()
    setError(problem)
    if (problem) return

    setLoading(true)
    try {
      const refCode = new URLSearchParams(window.location.search).get('ref') || ''
      const data = await api.register({
        ...form,
        salon_name: form.salon_name.trim(),
        owner_name: form.owner_name.trim(),
        email: form.email.trim().toLowerCase(),
        phone: form.phone.trim(),
        referral_code: refCode,
        lang,
      })
      // A full load, because the router sends anyone signed in on this page to
      // the dashboard and would win over navigate().
      setToken(data.token)
      window.location.assign('/admin/setup')
      return
    } catch (err) {
      if (err.code === 'slug_taken') { setEditLink(true); setError(t('register_error_link_taken')) }
      else if (err.code === 'email_taken') setError(t('register_error_email_taken'))
      else setError(err.message)
    }
    setLoading(false)
  }

  const inputClass = 'w-full border border-gray-300 rounded-xl px-3.5 py-3 text-base focus:outline-none focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500 transition'
  const labelClass = 'block text-sm font-medium text-gray-700 mb-1.5'

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {/* Top bar */}
      <div className="p-4">
        <Link to="/" className="inline-flex items-center gap-2 text-sm text-gray-500 hover:text-gray-900 transition">
          ← {t('register_back')}
        </Link>
      </div>

      {/* Register card */}
      <div className="flex-1 flex items-center justify-center px-4 pb-16">
        <div className="w-full max-w-md">
          <div className="text-center mb-8">
            <Link to="/" className="inline-flex items-center gap-2 text-2xl font-bold text-gray-900">
              <span className="w-10 h-10 bg-gradient-to-br from-pink-600 to-purple-600 rounded-xl flex items-center justify-center text-white font-bold text-xl">T</span>
              <span className="bg-gradient-to-r from-pink-600 to-purple-600 bg-clip-text text-transparent">Timia</span>
            </Link>
            <h1 className="text-xl font-semibold text-gray-900 mt-6 mb-1">{t('register_title')}</h1>
            <p className="text-sm text-gray-500">{t('register_subtitle')}</p>
          </div>

          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <div>
                <label htmlFor="rg-salon" className={labelClass}>{t('register_business_name')}</label>
                <input id="rg-salon" value={form.salon_name} placeholder={t('register_business_placeholder')} autoComplete="organization" className={inputClass}
                  onChange={e => setForm({ ...form, salon_name: e.target.value, ...(editLink ? {} : { slug: generateSlug(e.target.value) }) })} />
                {/* The link is worked out from the name. Editing it is optional. */}
                {editLink ? (
                  <div className="mt-2">
                    <label htmlFor="rg-link" className="block text-sm text-gray-600 mb-1">{t('register_booking_url')}: www.timia.nz/</label>
                    <input id="rg-link" value={form.slug} onChange={e => setForm({ ...form, slug: sanitizeSlug(e.target.value) })} placeholder="bella-hair" autoCapitalize="none" className={inputClass} />
                  </div>
                ) : form.slug && (
                  <p className="text-sm text-gray-500 mt-1.5 break-all">
                    www.timia.nz/<strong className="text-gray-700">{form.slug}</strong>{' '}
                    <button type="button" onClick={() => setEditLink(true)} className="text-pink-600 font-medium">{t('register_edit_link')}</button>
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="rg-owner" className={labelClass}>{t('register_owner_name')}</label>
                <input id="rg-owner" value={form.owner_name} onChange={e => setForm({ ...form, owner_name: e.target.value })}
                  placeholder={t('register_owner_placeholder')} autoComplete="name" className={inputClass} />
              </div>
              <div>
                <label htmlFor="rg-email" className={labelClass}>{t('register_email')}</label>
                <input id="rg-email" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })}
                  placeholder="you@example.com" autoComplete="email" className={inputClass} />
              </div>
              <div>
                <label htmlFor="rg-password" className={labelClass}>{t('register_password')}</label>
                <div className="relative">
                  <input id="rg-password" type={showPassword ? 'text' : 'password'} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })}
                    autoComplete="new-password" aria-describedby="rg-password-rules" className={`${inputClass} pr-20`} />
                  <button type="button" onClick={() => setShowPassword(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-gray-600 font-medium">
                    {showPassword ? t('register_pw_hide') : t('register_pw_show')}
                  </button>
                </div>
                <ul id="rg-password-rules" className="text-sm mt-1.5 space-y-0.5">
                  {PASSWORD_RULES.map(([key, ok]) => (
                    <li key={key} className={ok(form.password) ? 'text-green-700' : 'text-gray-500'}>{ok(form.password) ? '✓' : '•'} {t(key)}</li>
                  ))}
                </ul>
              </div>
              <div>
                <label htmlFor="rg-phone" className={labelClass}>{t('register_phone')} <span className="text-gray-500 font-normal">{t('register_website_optional')}</span></label>
                <input id="rg-phone" value={form.phone} type="tel" onChange={e => setForm({ ...form, phone: e.target.value })}
                  placeholder="021 123 4567" autoComplete="tel" className={inputClass} />
              </div>
              <label className="flex items-start gap-2 pt-1 cursor-pointer">
                <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} className="w-5 h-5 shrink-0 accent-pink-600" />
                <span className="text-sm text-gray-600">
                  {t('register_agree')} <Link to="/terms" className="text-pink-600 hover:underline" target="_blank">{t('register_terms')}</Link>
                </span>
              </label>
              {/* Next to the button: at the top of the card it was off-screen on
                  a phone, and the button looked broken. */}
              {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-xl text-sm">{error}</div>}
              <button type="submit" disabled={loading}
                className="w-full bg-pink-600 text-white py-3.5 rounded-xl hover:bg-pink-700 disabled:opacity-50 font-semibold transition">
                {loading ? t('register_creating') : t('register_create')}
              </button>
            </form>
          </div>

          <p className="text-center mt-5 text-sm text-gray-500">
            {t('register_has_account')} <Link to="/login" className="text-pink-600 font-medium hover:underline">{t('register_sign_in')}</Link>
          </p>
        </div>
      </div>
    </div>
  )
}
