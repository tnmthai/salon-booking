/**
 * Common services to tick during setup. Names are in English because salon
 * customers in NZ read them. Prices are left out on purpose: a made-up price
 * could go live and be booked before the owner notices.
 *
 * Each entry is [name, minutes, ticked by default].
 */
export const SERVICE_TEMPLATES = {
  nails: { icon: '💅', category: 'Nails', services: [
    ['Gel Manicure', 45, true], ['Gel Pedicure', 60, true], ['SNS / Dipping Powder', 60, true],
    ['Acrylic Full Set', 90], ['Acrylic Infill', 60], ['Classic Manicure', 30], ['Classic Pedicure', 45], ['Gel Removal', 20],
  ] },
  hair: { icon: '💇', category: 'Hair', services: [
    ["Women's Cut", 45, true], ["Men's Cut", 30, true], ['Blow Wave', 30, true],
    ["Children's Cut", 30], ['Root Tint', 90], ['Half Head Foils', 120], ['Full Head Foils', 150], ['Balayage', 180],
  ] },
  lashes: { icon: '👁', category: 'Lashes & Brows', services: [
    ['Classic Lash Set', 120, true], ['Lash Infill', 60, true], ['Lash Lift & Tint', 60, true],
    ['Volume Lash Set', 150], ['Brow Shape', 20], ['Brow Tint', 20], ['Brow Lamination', 45], ['Lash Removal', 30],
  ] },
  massage: { icon: '💆', category: 'Massage', services: [
    ['Relaxation Massage 60 min', 60, true], ['Relaxation Massage 90 min', 90, true], ['Deep Tissue Massage 60 min', 60, true],
    ['Hot Stone Massage', 90], ['Pregnancy Massage', 60], ['Back, Neck & Shoulders', 30],
  ] },
  barber: { icon: '💈', category: 'Barber', services: [
    ["Men's Cut", 30, true], ['Skin Fade', 45, true], ['Cut & Beard', 45, true],
    ['Beard Trim', 15], ['Kids Cut', 20], ['Buzz Cut', 15],
  ] },
  beauty: { icon: '✨', category: 'Beauty', services: [
    ['Facial', 60, true], ['Full Leg Wax', 45, true], ['Eyebrow Wax', 15, true],
    ['Half Leg Wax', 30], ['Bikini Wax', 30], ['Underarm Wax', 15], ['Makeup', 60],
  ] },
}
